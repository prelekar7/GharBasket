"""Refund to source (spec §3.3, ADR-0004): unused wallet money goes back only to the payments it
came from.

- The request posts the ledger at once, one `refund_to_source` entry per part (wallet →
  razorpay_clearing), and queues the parts. It never calls Razorpay: `send_refunds` does.
- Parts are split over the user's paid top-ups, newest first, within Razorpay's refund window,
  and only over top-ups of the running RAZORPAY_MODE (spec §3.10): another mode's share is what
  no source can take.
- A part in flight (pending or sent) holds its room under the ₹10,000 cap, so when Razorpay
  fails it the money goes back into the wallet (`refund_to_source_failed`); if an order refund
  to source has kept the balance up meanwhile and it no longer fits, the part is moved or
  unclaimed (settlement.py).
- `send_refunds` sends the parts to Razorpay, and its webhooks settle them.
"""

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.billing import revenue, service, wallet
from gharbasket.modules.billing.models import (
    JournalEntry,
    LedgerAccount,
    Payment,
    Posting,
    Refund,
    RefundPart,
)
from gharbasket.modules.billing.schemas import RefundOut, RefundPartOut
from gharbasket.modules.billing.service import Leg
from gharbasket.platform import audit
from gharbasket.platform.errors import ProblemError
from gharbasket.platform.pagination import decode_cursor, encode_cursor
from gharbasket.platform.settings import Settings, get_settings

MIN_PAISE = 100  # ₹1, Razorpay's smallest refund
DAILY_LIMIT = 3  # requests per IST day
SETTLED = ("processed", "partly_failed", "failed")  # a refund's final states


def refund_not_found() -> ProblemError:
    return ProblemError(404, "billing.refund_not_found", "No such refund.")


def _too_small(refundable: int) -> ProblemError:
    return ProblemError(
        422,
        "billing.refund_too_small",
        "Refund at least ₹1.",
        extra={"refundable_paise": refundable},
    )


@dataclass(frozen=True)
class Room:
    payment: Payment
    room_paise: int  # what this top-up can still take back


async def rooms(
    session: AsyncSession, user_id: uuid.UUID, settings: Settings, now: datetime
) -> list[Room]:
    """The top-ups that can still take money back, newest first. A top-up's `created_at` (its
    order) is never later than its capture, so the window is never stretched. Only the running
    mode's: the other Razorpay account cannot refund a payment it never took (spec §3.10)."""
    taken = (
        select(RefundPart.payment_id, func.sum(RefundPart.amount_paise).label("paise"))
        .where(RefundPart.status != "failed")
        .group_by(RefundPart.payment_id)
        .subquery()
    )
    providers = ("razorpay", "dev") if settings.is_local else ("razorpay",)
    rows = await session.execute(
        select(Payment, func.coalesce(taken.c.paise, 0))
        .outerjoin(taken, taken.c.payment_id == Payment.id)
        .where(
            Payment.user_id == user_id,
            Payment.status == "paid",
            Payment.provider.in_(providers),
            Payment.mode == settings.razorpay_mode,
            Payment.provider_payment_id.is_not(None),
            Payment.created_at >= now - timedelta(days=settings.razorpay_refund_window_days),
        )
        .order_by(Payment.created_at.desc(), Payment.id.desc())
    )
    return [Room(p, p.amount_paise - int(t)) for p, t in rows.all() if p.amount_paise > t]


async def refundable(
    session: AsyncSession, user_id: uuid.UUID, settings: Settings, now: datetime | None = None
) -> int:
    found = await rooms(session, user_id, settings, now or datetime.now(UTC))
    return min(await wallet.balance(session, user_id), sum(r.room_paise for r in found))


async def wallet_account(session: AsyncSession, user_id: uuid.UUID) -> LedgerAccount:
    return await service.owned_account(
        session, "wallet", "user", user_id, kind="liability", lock=True
    )


async def request_refund(
    session: AsyncSession,
    user_id: uuid.UUID,
    amount_paise: int | None,
    *,
    settings: Settings,
    idempotency_key: str,
    now: datetime | None = None,
) -> Refund:
    """POST /v1/wallet/refund-to-source: `None` sends back everything refundable."""
    now = now or datetime.now(UTC)
    account = await wallet_account(session, user_id)  # requests of one user run one at a time
    open_refund = (
        await session.execute(
            select(Refund.id).where(
                Refund.user_id == user_id,
                Refund.reason != "order",  # an order refund runs beside the customer's own
                Refund.status.not_in(SETTLED),
            )
        )
    ).scalar()
    if open_refund is not None:
        raise ProblemError(
            409,
            "billing.refund_in_progress",
            "An earlier refund is still on its way.",
            extra={"refund_id": str(open_refund)},
        )
    day_start = now.astimezone(wallet.IST).replace(hour=0, minute=0, second=0, microsecond=0)
    today = (
        await session.execute(
            select(func.count()).where(
                Refund.user_id == user_id,
                Refund.reason == "customer",
                Refund.created_at >= day_start,
            )
        )
    ).scalar_one()
    if today >= DAILY_LIMIT:
        raise ProblemError(
            429, "billing.too_many_refunds", "At most 3 refunds a day. Try again tomorrow."
        )
    found = await rooms(session, user_id, settings, now)
    can = min(await service.balance(session, account), sum(r.room_paise for r in found))
    amount = can if amount_paise is None else amount_paise
    if amount < MIN_PAISE:
        raise _too_small(can)
    if amount > can:
        raise ProblemError(
            422,
            "billing.refund_exceeds_refundable",
            "That is more than can go back to your payments.",
            extra={"refundable_paise": can},
        )
    refund = await _create(session, account, user_id, amount, found, "customer", idempotency_key)
    await audit.record(
        session,
        actor_user_id=user_id,
        action="billing.refund_requested",
        entity_type="refund",
        entity_id=str(refund.id),
        after={"amount_paise": amount, "reason": "customer"},
    )
    return refund


async def _create(
    session: AsyncSession,
    account: LedgerAccount,
    user_id: uuid.UUID,
    amount: int,
    found: list[Room],
    reason: str,
    key: str | None,
) -> Refund:
    refund = await _new_refund(session, user_id, amount, reason, key)
    await _split(session, account, refund, amount, found)
    return refund


async def _new_refund(
    session: AsyncSession,
    user_id: uuid.UUID,
    amount: int,
    reason: str,
    key: str | None,
    order_id: uuid.UUID | None = None,
) -> Refund:
    refund = Refund(
        user_id=user_id,
        amount_paise=amount,
        reason=reason,
        status="pending",
        idempotency_key=key,
        order_id=order_id,
    )
    session.add(refund)
    await session.flush()
    return refund


async def _split(
    session: AsyncSession, account: LedgerAccount, refund: Refund, amount: int, found: list[Room]
) -> None:
    left = amount
    for room in found:  # newest first; one part per top-up
        take = min(room.room_paise, left)
        if take > 0:
            await add_part(session, account, refund, room.payment, take)
            left -= take
    if left:
        raise ValueError("the refund is larger than its top-ups can take")
    await session.refresh(refund)


async def refund_order_to_source(
    session: AsyncSession,
    account: LedgerAccount,
    user_id: uuid.UUID,
    order_id: uuid.UUID,
    amount: int,
    reason: str,
    details: dict[str, str],
    committed_paise: int,
) -> JournalEntry:
    """An order refund the wallet cannot take (spec §3.3): the whole of it goes to the payment
    source. The `refund` entry is posted as usual (so every reader of order refunds is unchanged),
    then the parts take the same amount out again: the balance ends where it started. All or
    nothing: when the top-ups cannot take it, `billing.wallet_limit` and nothing is posted. The
    caller holds the wallet's row lock; this is not a customer request, so the one-refund and
    three-a-day rules do not apply."""
    found = await rooms(session, user_id, get_settings(), datetime.now(UTC))
    if amount < MIN_PAISE or amount > sum(r.room_paise for r in found):
        raise wallet.wallet_limit(max(0, wallet.CAP_PAISE - committed_paise))
    legs = await revenue.refund_legs(session, order_id, amount)  # after delivery: sales (§3.9)
    refund = await _new_refund(
        session, user_id, amount, "order", f"order:{order_id}:{reason}", order_id
    )
    entry, _ = await service.post(
        session,
        kind="refund",
        key=f"refund:{order_id}:{reason}",
        legs=[*legs, Leg(account, -amount)],
        ref_type="order",
        ref_id=order_id,
        details={**details, "to_source": str(refund.id)},
    )
    await _split(session, account, refund, amount, found)
    return entry


async def add_part(
    session: AsyncSession,
    account: LedgerAccount,
    refund: Refund,
    payment: Payment,
    amount: int,
    replaces: uuid.UUID | None = None,
) -> RefundPart:
    """One part and its `refund_to_source` entry (wallet → razorpay_clearing), keyed by the part."""
    part_id = (await session.execute(select(func.uuidv7()))).scalar_one()
    clearing = await service.platform_account(session, "razorpay_clearing")
    entry, _ = await service.post(
        session,
        kind="refund_to_source",
        key=f"rts:{part_id}",
        legs=[Leg(account, amount), Leg(clearing, -amount)],
        ref_type="refund",
        ref_id=refund.id,
        details={"part_id": str(part_id), "topup_id": str(payment.id)},
    )
    part = RefundPart(
        id=part_id,
        refund_id=refund.id,
        payment_id=payment.id,
        replaces_part_id=replaces,
        amount_paise=amount,
        status="pending",
        entry_id=entry.id,
    )
    session.add(part)
    await session.flush()
    return part


async def post_unclaimed(
    session: AsyncSession,
    account: LedgerAccount,
    amount: int,
    key: str,
    refund_id: uuid.UUID | None,
) -> None:
    """Money no payment can take back: a platform liability, never revenue (spec §3.3)."""
    unclaimed = await service.platform_account(session, "unclaimed_balances")
    await service.post(
        session,
        kind="unclaimed",
        key=key,
        legs=[Leg(account, amount), Leg(unclaimed, -amount)],
        ref_type="refund" if refund_id else None,
        ref_id=refund_id,
    )


async def close_wallet(
    session: AsyncSession, user_id: uuid.UUID, reason: str, settings: Settings
) -> Refund | None:
    """Account deletion (M1 §3.5): the refundable balance becomes one refund, the rest goes to
    `unclaimed_balances`. Not limited by the one-refund or three-a-day rules."""
    account = await wallet_account(session, user_id)
    balance = await service.balance(session, account)
    if balance == 0:
        return None
    found = await rooms(session, user_id, settings, datetime.now(UTC))
    amount = min(balance, sum(r.room_paise for r in found))
    refund = None
    if amount >= MIN_PAISE:
        refund = await _create(session, account, user_id, amount, found, reason, None)
    rest = balance - (refund.amount_paise if refund else 0)
    if rest:
        # The first close of an account keeps the plain key; a later one (deleted again after
        # "Keep my account", or money that came in during the grace period) gets its own, since
        # the same key with another amount is a 409.
        key = f"unclaimed:{user_id}"
        if await service.find_entry(session, key) is not None:
            key = f"{key}:{uuid.uuid4().hex}"
        await post_unclaimed(session, account, rest, key, None)
    await audit.record(
        session,
        actor_user_id=None,
        action="billing.wallet_closed",
        entity_type="wallet",
        entity_id=str(user_id),
        after={"refund_id": str(refund.id) if refund else None, "unclaimed_paise": rest},
    )
    return refund


async def closing_refund(
    session: AsyncSession, user_id: uuid.UUID, since: datetime
) -> Refund | None:
    """The newest `account_deleted` refund of the user created at or after `since`, if any."""
    return await session.scalar(
        select(Refund)
        .where(
            Refund.user_id == user_id,
            Refund.reason == "account_deleted",
            Refund.created_at >= since,
        )
        .order_by(Refund.created_at.desc(), Refund.id.desc())
        .limit(1)
    )


async def wallet_closed(session: AsyncSession, user_id: uuid.UUID) -> bool:
    return (
        await wallet.balance(session, user_id) == 0
        and await wallet.in_flight_paise(session, user_id) == 0
    )


# --- reading -----------------------------------------------------------------------------------


async def get_refund(session: AsyncSession, user_id: uuid.UUID, refund_id: uuid.UUID) -> Refund:
    refund = await session.get(Refund, refund_id)
    if refund is None or refund.user_id != user_id:  # someone else's looks like no refund
        raise refund_not_found()
    return refund


async def list_refunds(
    session: AsyncSession, user_id: uuid.UUID, cursor: str | None, limit: int
) -> tuple[list[Refund], str | None]:
    """Newest first (uuidv7 ids)."""
    stmt = select(Refund).where(Refund.user_id == user_id)
    if cursor is not None:
        try:
            before = uuid.UUID(str(decode_cursor(cursor).get("before")))
        except ValueError as exc:
            raise ProblemError(422, "request.invalid_cursor", "The cursor is not valid.") from exc
        stmt = stmt.where(Refund.id < before)
    found = list(
        (await session.execute(stmt.order_by(Refund.id.desc()).limit(limit + 1))).scalars()
    )
    more = len(found) > limit
    found = found[:limit]
    return found, encode_cursor({"before": str(found[-1].id)}) if more else None


async def to_out(session: AsyncSession, refund: Refund) -> RefundOut:
    rows = await session.execute(
        select(RefundPart, Payment.provider_payment_id)
        .join(Payment, Payment.id == RefundPart.payment_id)
        .where(RefundPart.refund_id == refund.id)
        .order_by(RefundPart.id)
    )
    return RefundOut(
        id=refund.id,
        amount_paise=refund.amount_paise,
        reason=refund.reason,  # pyright: ignore[reportArgumentType]
        order_id=refund.order_id,
        status=refund.status,  # pyright: ignore[reportArgumentType]
        parts=[
            RefundPartOut(
                topup_id=part.payment_id,
                razorpay_payment_id=payment_ref or "",
                amount_paise=part.amount_paise,
                status=part.status,  # pyright: ignore[reportArgumentType]
                razorpay_refund_id=part.provider_refund_id,
            )
            for part, payment_ref in rows.all()
        ],
        created_at=refund.created_at,
        settled_at=refund.settled_at,
    )


# --- the order refunds list (spec §3.8) ----------------------------------------------------------


@dataclass(frozen=True)
class OrderRefund:
    """One `refund` journal entry of an order: the money that went back for it."""

    entry_id: uuid.UUID
    order_id: uuid.UUID
    reason: str  # the entry's code, e.g. "short_<hex>"
    amount_paise: int
    refund_id: uuid.UUID | None  # to source (a full wallet, §3.3): the Refund that sends it
    refund_status: str | None  # and its status
    created_at: datetime


async def order_refunds(session: AsyncSession, order_ids: Iterable[uuid.UUID]) -> list[OrderRefund]:
    """Every `refund` entry whose ref is one of the orders, newest first (created_at, id). It
    reads M5's own tables only: no order, household or name."""
    ids = set(order_ids)
    if not ids:
        return []
    entries = list(
        await session.scalars(
            select(JournalEntry)
            .where(
                JournalEntry.kind == "refund",
                JournalEntry.ref_type == "order",
                JournalEntry.ref_id.in_(ids),
            )
            .order_by(JournalEntry.created_at.desc(), JournalEntry.id.desc())
        )
    )
    if not entries:
        return []
    # The entry moves unearned_revenue (or, after delivery, sales_revenue) -> wallet: its debit
    # legs are the amount.
    rows = await session.execute(
        select(Posting.entry_id, func.sum(Posting.amount))
        .where(Posting.entry_id.in_([e.id for e in entries]), Posting.amount > 0)
        .group_by(Posting.entry_id)
    )
    amounts = {entry_id: int(total) for entry_id, total in rows.all()}
    to_source: dict[uuid.UUID, uuid.UUID] = {}
    for entry in entries:
        try:
            if (raw := (entry.details or {}).get("to_source")) is not None:
                to_source[entry.id] = uuid.UUID(str(raw))
        except ValueError:
            continue
    statuses: dict[uuid.UUID, str] = {}
    if to_source:
        found = await session.execute(
            select(Refund.id, Refund.status).where(Refund.id.in_(set(to_source.values())))
        )
        statuses = {refund_id: status for refund_id, status in found.all()}
    out: list[OrderRefund] = []
    for entry in entries:
        assert entry.ref_id is not None
        refund_id = to_source.get(entry.id)
        code = (entry.details or {}).get("reason") or entry.idempotency_key.rsplit(":", 1)[-1]
        out.append(
            OrderRefund(
                entry_id=entry.id,
                order_id=entry.ref_id,
                reason=str(code),
                amount_paise=int(amounts.get(entry.id, 0)),
                refund_id=refund_id,
                refund_status=None if refund_id is None else statuses.get(refund_id, "pending"),
                created_at=entry.created_at,
            )
        )
    return out
