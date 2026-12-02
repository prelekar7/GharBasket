"""Facade of M5 Billing & Ledger: the only module other modules may import.

For M4 (spec §3.1, "For other modules"): call these inside your own transaction. Each movement is
keyed by the order (and reason), so a retried cut-off or refund never moves money twice.

For M1's account deletion (spec §3.3, M1 §3.5): `close_wallet` in the deletion's transaction, and
`wallet_closed` before the purge. For M9 (§3.6): `credit_points` credits Kindness points once per
source (a referral, a donation).

For M8 (spec §3.5): `accrue_earning` owes a partner for work on an order, once per (partner, basis,
order); `partner_week` (with that week's `PayoutOut`s) and `partner_rolling_earnings` read the
earnings back. `billing.payout_sent` tells M11 a weekly payout was paid or failed. For M8's income
certificate (§3.7): `partner_months` reads a partner's earned, paid-out and owed money per month.

For M1's purge (M1 §3.5): `partner_payable_open` tells whether a partner is still owed money.

For M4's refunds list (spec §3.8): `order_refunds` reads the `refund` entries of a set of orders.
For M4's revenue probe (spec §3.9): `held_paise` reads what each order holds in unearned_revenue.

`billing.cutover_completed` (spec §3.10): M11 tells every admin.

For M12 (M12 §3.1): `earning_facts` and `kindness_facts`, the ledger read back as fact rows; after
the cut-over (spec §3.10) `cutover_at` and `earning_facts(after_cutover=True)`, so the money views
count only entries after the `test_mode_closed` entry.
"""

import copy
import uuid
from collections.abc import Iterable
from datetime import datetime
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.billing import refunds, revenue, service
from gharbasket.modules.billing.earnings import (
    BasisTotal,
    DayTotal,
    EarningEntry,
    PartnerWeek,
    accrue_earning,
    partner_rolling_earnings,
    partner_week,
)
from gharbasket.modules.billing.events import (
    CUTOVER_COMPLETED,
    PAYOUT_SENT,
    POINTS_CREDITED,
    POINTS_DONATED,
    REFUND_TO_SOURCE_SETTLED,
    WALLET_TOPPED_UP,
)
from gharbasket.modules.billing.facts import (
    EarningFact,
    KindnessFact,
    cutover_at,
    earning_facts,
    kindness_facts,
)
from gharbasket.modules.billing.kindness import credit_points
from gharbasket.modules.billing.models import (
    JournalEntry,
    Payment,
    PaymentWebhook,
    PointsLot,
    Posting,
)
from gharbasket.modules.billing.months import MonthTotal, PartnerMonths, partner_months
from gharbasket.modules.billing.payouts import partner_payable_open
from gharbasket.modules.billing.refunds import OrderRefund, order_refunds, wallet_closed
from gharbasket.modules.billing.schemas import PayoutOut, RefundOut
from gharbasket.modules.billing.wallet import (
    InsufficientBalance,
    balance,
    balances,
    debit_for_order,
    refund_to_wallet,
)
from gharbasket.platform.settings import Settings, get_settings

__all__ = [
    "CUTOVER_COMPLETED",
    "PAYOUT_SENT",
    "POINTS_CREDITED",
    "POINTS_DONATED",
    "REFUND_TO_SOURCE_SETTLED",
    "WALLET_TOPPED_UP",
    "BasisTotal",
    "DayTotal",
    "EarningEntry",
    "EarningFact",
    "InsufficientBalance",
    "KindnessFact",
    "MonthTotal",
    "OrderRefund",
    "PartnerMonths",
    "PartnerWeek",
    "PayoutOut",
    "RefundOut",
    "accrue_earning",
    "anonymise_for_user",
    "balance",
    "balances",
    "close_wallet",
    "closing_refund",
    "credit_points",
    "cutover_at",
    "debit_for_order",
    "earning_facts",
    "export_for_user",
    "held_paise",
    "kindness_facts",
    "order_refunds",
    "partner_months",
    "partner_payable_open",
    "partner_rolling_earnings",
    "partner_week",
    "refund_to_wallet",
    "wallet_closed",
]


# What a purged user's stored webhook entities keep (M1 §3.5): what topups.handle_event and the
# refund and reconciliation code read, and nothing that names or reaches a person.
KEPT = frozenset(
    {
        "id",
        "entity",
        "order_id",
        "payment_id",
        "amount",
        "amount_paid",
        "amount_due",
        "amount_refunded",
        "currency",
        "status",
        "method",
        "captured",
        "refund_status",
        "receipt",
        "speed_processed",
        "error_code",
        "error_reason",
        "fee",
        "tax",
        "created_at",
    }
)


async def close_wallet(
    session: AsyncSession,
    user_id: uuid.UUID,
    reason: str = "account_deleted",
    *,
    settings: Settings | None = None,
) -> RefundOut | None:
    """The deleted account's refundable balance becomes one refund to its payments (sent by the
    `send_refunds` job); what no payment can take goes to `unclaimed_balances`. None when the
    wallet is empty or nothing could be refunded."""
    refund = await refunds.close_wallet(session, user_id, reason, settings or get_settings())
    return None if refund is None else await refunds.to_out(session, refund)


async def closing_refund(
    session: AsyncSession, user_id: uuid.UUID, since: datetime
) -> RefundOut | None:
    """The refund `close_wallet` made for a deletion asked for at `since` or later (M1 §3.5: a
    repeated `DELETE /v1/me` answers the same refund without making another). Read-only."""
    refund = await refunds.closing_refund(session, user_id, since)
    return None if refund is None else await refunds.to_out(session, refund)


async def held_paise(session: AsyncSession, order_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, int]:
    """What each order still holds in unearned_revenue (spec §3.9): paid, less refunds and
    recognised revenue; an order M5 does not know reads 0. Reads only, M5's own tables."""
    return await revenue.held_by_order(session, order_ids)


async def export_for_user(session: AsyncSession, user_id: uuid.UUID) -> dict[str, Any]:
    """M5's section of the user's data export (M1 §3.3), read-only: wallet entries, top-ups and
    Kindness points lots. Razorpay ids only; card and UPI details never reach us, and webhook
    bodies are not exported."""
    wallet = await service.find_account(session, "wallet", "user", user_id)
    entries: list[dict[str, Any]] = []
    if wallet is not None:
        rows = await session.execute(
            select(JournalEntry, Posting.amount)
            .join(Posting, Posting.entry_id == JournalEntry.id)
            .where(Posting.account_id == wallet.id)
            .order_by(JournalEntry.id)
        )
        entries = [
            {**entry.as_dict(exclude={"idempotency_key"}), "amount_paise": -amount}
            for entry, amount in rows.all()
        ]
    topups = await session.execute(
        select(Payment).where(Payment.user_id == user_id).order_by(Payment.id)
    )
    lots = await session.execute(
        select(PointsLot).where(PointsLot.user_id == user_id).order_by(PointsLot.id)
    )
    return {
        "wallet_balance_paise": await balance(session, user_id),
        "wallet_entries": entries,  # into the wallet +, out of it -
        "topups": [payment.as_dict() for payment in topups.scalars()],
        "kindness_points": [lot.as_dict(exclude={"entry_id"}) for lot in lots.scalars()],
    }


async def anonymise_for_user(
    session: AsyncSession, user_id: uuid.UUID, household_id: uuid.UUID | None
) -> dict[str, int]:
    """M1's purge (M1 §3.5, order 9). The ledger is append-only and top-ups stay for
    reconciliation. The stored Razorpay webhooks about the user's payments keep only the
    allowlisted fields of each entity (`KEPT`): contact, email, vpa, card and bank details,
    customer and token ids, notes and acquirer data all go, however deeply they are nested."""
    paid = select(Payment.provider_order_id).where(Payment.user_id == user_id)
    refs = select(Payment.provider_payment_id).where(Payment.user_id == user_id)
    body = PaymentWebhook.payload["payload"]
    hooks = await session.scalars(
        select(PaymentWebhook).where(
            or_(
                body["payment"]["entity"]["order_id"].astext.in_(paid),
                body["payment"]["entity"]["id"].astext.in_(refs),
                body["order"]["entity"]["id"].astext.in_(paid),
                body["refund"]["entity"]["payment_id"].astext.in_(refs),
            )
        )
    )
    redacted = 0
    for hook in hooks.all():
        payload = copy.deepcopy(hook.payload)
        for part in (payload.get("payload") or {}).values():
            if isinstance(part, dict) and isinstance(part.get("entity"), dict):
                part["entity"] = {k: v for k, v in part["entity"].items() if k in KEPT}
        if payload != hook.payload:
            hook.payload, redacted = payload, redacted + 1  # a new dict: JSONB sees the change
    return {"payment_webhooks": redacted}
