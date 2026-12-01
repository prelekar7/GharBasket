"""Tables of M5 Billing & Ledger. Every table sets `__table_args__ = {"schema": SCHEMA}`.

The double-entry ledger (spec §4.1, handbook 05 §5.7): accounts, journal entries and their
postings. Amounts are signed minor units, debit positive and credit negative, so the postings of
an entry sum to zero per currency; a deferred constraint trigger (see the migration) refuses any
transaction where they don't, and entries and postings can never be updated or deleted.

Also the top-up payments and the Razorpay webhooks that settle them (spec §3.1), the lots of
Kindness points with their expiry (§3.6), refunds of wallet money to the payments it came from
(§3.3), the hourly reconciliation with Razorpay (§3.4), and partners' weekly payouts (§3.5).
"""

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from gharbasket.platform.db import Base

SCHEMA = "billing"

CURRENCIES = ("INR", "KINDNESS_PTS")
# `equity`: only `test_funds`, the other side of the cut-over's closing entry (spec §3.10).
ACCOUNT_KINDS = ("asset", "liability", "revenue", "expense", "equity")
OWNER_TYPES = ("platform", "user", "partner")
ENTRY_KINDS = (
    "topup",
    "topup_bonus",
    "box_debit",
    "refund",
    "adjustment",
    # Kindness points (§3.6), a separate currency (KINDNESS_PTS), never money.
    "points_earned",
    "points_expired",
    "points_donated",
    # Refunds of wallet money to the payments it came from (§3.3).
    "refund_to_source",
    "refund_to_source_failed",
    "unclaimed",
    # What a partner is owed for work on an order (M5 §3.5).
    "earning",
    # A weekly payout of what a partner is owed, and its reversal when the provider fails it.
    "payout",
    "payout_reversed",
    # An order's unearned money recognised as revenue when it is delivered (M5 §3.9).
    "revenue",
    # The cut-over's one entry that brings every INR account to zero (M5 §3.10).
    "test_mode_closed",
)
REF_TYPES = ("topup", "order", "donation", "referral", "refund", "payout", "cutover")
PROVIDERS = ("razorpay", "dev")
PAYMENT_PURPOSES = ("topup",)
# Stored states; "expired" is shown for a "created" top-up past `expires_at` (spec §3.1).
PAYMENT_STATUSES = ("created", "paid", "failed", "refunded")
# Which Razorpay account (RAZORPAY_MODE, spec §3.10) a payment was made in; a dev one is "test".
PAYMENT_MODES = ("test", "live")
REFUND_REASONS = ("customer", "account_deleted", "order")
REFUND_STATUSES = ("pending", "processing", "processed", "partly_failed", "failed")
OPEN_REFUND = "status IN ('pending', 'processing') AND reason = 'customer'"
PART_STATUSES = ("pending", "sent", "processed", "failed")
IN_FLIGHT = ("pending", "sent")
RECON_KINDS = (
    "captured_not_credited",
    "credited_not_captured",
    "amount_mismatch",
    "unknown_payment",
    "refund_status_mismatch",
    "refund_unknown",
    "refund_stuck",
)
RECON_STATUSES = ("open", "healed", "resolved")
RUN_STATUSES = ("ok", "skipped", "failed")
PAYOUT_STATUSES = ("held", "pending", "processing", "processed", "failed")
HOLD_REASONS = ("kyc_incomplete", "suspended", "no_payout_account")
PAYOUT_PROVIDERS = ("simulated", "razorpay_route")
# Money is out of partner_payable (a `payout` entry stands, not reversed).
PAYOUT_SENT = ("pending", "processing", "processed")
# Money is back in (or never left) partner_payable and waits for the next run or a retry.
PAYOUT_OPEN = ("held", "failed")


def _one_of(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class LedgerAccount(Base):
    """One account per (code, owner, currency): `wallet` for each user, one of each platform
    account (`razorpay_clearing`, `unearned_revenue`, …) with no owner."""

    __tablename__ = "ledger_accounts"
    __table_args__ = (
        CheckConstraint(_one_of("currency", CURRENCIES), name="currency"),
        CheckConstraint(_one_of("kind", ACCOUNT_KINDS), name="kind"),
        CheckConstraint(_one_of("owner_type", OWNER_TYPES), name="owner_type"),
        CheckConstraint("(owner_type = 'platform') = (owner_id IS NULL)", name="owner"),
        UniqueConstraint(
            "code", "owner_type", "owner_id", "currency", postgresql_nulls_not_distinct=True
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    code: Mapped[str] = mapped_column(String(40))
    owner_type: Mapped[str] = mapped_column(String(16))
    # A user or partner id from another module: no foreign key across schemas.
    owner_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    currency: Mapped[str] = mapped_column(String(16))
    kind: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class JournalEntry(Base):
    __tablename__ = "journal_entries"
    __table_args__ = (
        CheckConstraint(_one_of("kind", ENTRY_KINDS), name="kind"),
        CheckConstraint(f"ref_type IS NULL OR {_one_of('ref_type', REF_TYPES)}", name="ref_type"),
        Index(None, "ref_type", "ref_id"),  # an order's entries (§3.8, §3.9)
        {"schema": SCHEMA},
    )

    # uuidv7: time-ordered, so "newest first" is "id descending".
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    kind: Mapped[str] = mapped_column(String(32))
    ref_type: Mapped[str | None] = mapped_column(String(16))
    ref_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    details: Mapped[dict[str, Any] | None] = mapped_column(JSONB)  # e.g. {"delivery_date": …}
    # What caused the entry ("box:<order id>"): posting the same cause twice is a no-op.
    idempotency_key: Mapped[str] = mapped_column(String(160), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Posting(Base):
    __tablename__ = "postings"
    __table_args__ = (
        CheckConstraint("amount <> 0", name="amount"),
        Index(None, "account_id", "entry_id"),
        {"schema": SCHEMA},
    )

    entry_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.journal_entries.id", ondelete="RESTRICT"), primary_key=True
    )
    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.ledger_accounts.id", ondelete="RESTRICT"), primary_key=True
    )
    amount: Mapped[int] = mapped_column(BigInteger)  # minor units: paise or points


class Payment(Base):
    """A wallet top-up: our record of a Razorpay order (or a dev order) and how it ended."""

    __tablename__ = "payments"
    __table_args__ = (
        CheckConstraint(_one_of("provider", PROVIDERS), name="provider"),
        CheckConstraint(_one_of("purpose", PAYMENT_PURPOSES), name="purpose"),
        CheckConstraint(_one_of("status", PAYMENT_STATUSES), name="status"),
        CheckConstraint(_one_of("mode", PAYMENT_MODES), name="mode"),
        CheckConstraint("amount_paise > 0", name="amount_paise"),
        Index(None, "user_id", "status"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid)  # M1's user; no foreign key across schemas
    provider: Mapped[str] = mapped_column(String(16))
    purpose: Mapped[str] = mapped_column(String(16), server_default="topup")
    amount_paise: Mapped[int] = mapped_column(BigInteger)
    status: Mapped[str] = mapped_column(String(16), server_default="created")
    # The code always sets it; the default only keeps an API of the previous release (during a
    # deploy) writing what it ran in, `test`.
    mode: Mapped[str] = mapped_column(Text, server_default="test")
    provider_order_id: Mapped[str | None] = mapped_column(String(64), unique=True)
    provider_payment_id: Mapped[str | None] = mapped_column(String(64), unique=True)
    provider_refund_id: Mapped[str | None] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class PaymentWebhook(Base):
    """Every webhook delivery, stored once by Razorpay's event id (they arrive at least once)."""

    __tablename__ = "payment_webhooks"
    __table_args__ = (
        Index(None, "received_at"),  # purge_payment_webhooks finds rows past 180 days
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    provider: Mapped[str] = mapped_column(String(16))
    event_id: Mapped[str] = mapped_column(String(80), unique=True)
    event: Mapped[str] = mapped_column(String(80))
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    outcome: Mapped[str | None] = mapped_column(String(40))  # credited, ignored, unknown_order…
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PointsLot(Base):
    """One credit of Kindness points and what is left of it: the expiry schedule (§3.6). The
    balance is still the sum of postings to `kindness:<user>`, and Σ remaining equals it."""

    __tablename__ = "points_lots"
    __table_args__ = (
        CheckConstraint("points > 0", name="points"),
        CheckConstraint("remaining >= 0 AND remaining <= points", name="remaining"),
        UniqueConstraint("source_type", "source_id"),
        Index(None, "user_id", "expires_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid)  # M1's user; no foreign key across schemas
    points: Mapped[int] = mapped_column(Integer)
    remaining: Mapped[int] = mapped_column(Integer)
    earned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # What earned them (M9): "donation", "referral" or "referral_welcome", and that row's id.
    source_type: Mapped[str] = mapped_column(String(40))
    source_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    entry_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.journal_entries.id", ondelete="RESTRICT")
    )


class Refund(Base):
    """Wallet money going back to the payments it came from (spec §3.3), in one or more parts."""

    __tablename__ = "refunds"
    __table_args__ = (
        CheckConstraint(_one_of("reason", REFUND_REASONS), name="reason"),
        CheckConstraint(_one_of("status", REFUND_STATUSES), name="status"),
        CheckConstraint("amount_paise > 0", name="amount_paise"),
        CheckConstraint("(reason = 'order') = (order_id IS NOT NULL)", name="order_id"),
        # One customer refund in progress per user, even for two requests at the same moment.
        Index(
            "ix_billing_refunds_one_open",
            "user_id",
            unique=True,
            postgresql_where=text(OPEN_REFUND),
        ),
        Index(None, "user_id", "id"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid)  # M1's user; no foreign key across schemas
    amount_paise: Mapped[int] = mapped_column(BigInteger)
    reason: Mapped[str] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(16), server_default="pending")
    idempotency_key: Mapped[str | None] = mapped_column(String(255))  # none for account deletion
    # The order of an "order" refund (M4's id; no foreign key across schemas), else none.
    order_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    settled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class RefundPart(Base):
    """The share of a refund one top-up takes back: one Razorpay refund, sent by `send_refunds`."""

    __tablename__ = "refund_parts"
    __table_args__ = (
        CheckConstraint(_one_of("status", PART_STATUSES), name="status"),
        CheckConstraint("amount_paise > 0", name="amount_paise"),
        Index(None, "status", "next_attempt_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    refund_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.refunds.id", ondelete="RESTRICT"), index=True
    )
    payment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.payments.id", ondelete="RESTRICT"), index=True
    )
    # A failed part of a deleting account is moved once to another top-up (spec §3.3).
    replaces_part_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.refund_parts.id", ondelete="RESTRICT")
    )
    amount_paise: Mapped[int] = mapped_column(BigInteger)
    status: Mapped[str] = mapped_column(String(16), server_default="pending")
    provider_refund_id: Mapped[str | None] = mapped_column(String(64), unique=True)
    attempts: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(String(200))
    entry_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.journal_entries.id", ondelete="RESTRICT")
    )
    failed_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.journal_entries.id", ondelete="RESTRICT")
    )
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    settled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ReconciliationRun(Base):
    """One run of `reconcile_payments` (spec §3.4): its window and what it found."""

    __tablename__ = "reconciliation_runs"
    __table_args__ = (
        CheckConstraint(_one_of("status", RUN_STATUSES), name="status"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    scheduled_for: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    window_from: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    window_to: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(16))
    checked: Mapped[int] = mapped_column(server_default=text("0"))
    healed: Mapped[int] = mapped_column(server_default=text("0"))
    opened: Mapped[int] = mapped_column(server_default=text("0"))
    error: Mapped[str | None] = mapped_column(String(200))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ReconciliationItem(Base):
    """A mismatch between Razorpay and our records: healed by the job, or open until an admin
    resolves it with a note (which moves no money). One open item per (kind, razorpay_ref)."""

    __tablename__ = "reconciliation_items"
    __table_args__ = (
        CheckConstraint(_one_of("kind", RECON_KINDS), name="kind"),
        CheckConstraint(_one_of("status", RECON_STATUSES), name="status"),
        Index(
            "ix_billing_reconciliation_items_one_open",
            "kind",
            "razorpay_ref",
            unique=True,
            postgresql_where=text("status = 'open'"),
        ),
        Index(None, "status", "id"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    run_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.reconciliation_runs.id", ondelete="RESTRICT")
    )
    kind: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16))
    razorpay_ref: Mapped[str] = mapped_column(String(64))
    topup_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.payments.id", ondelete="RESTRICT")
    )
    refund_part_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.refund_parts.id", ondelete="RESTRICT")
    )
    user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)  # M1's user; no foreign key
    expected_paise: Mapped[int | None] = mapped_column(BigInteger)
    actual_paise: Mapped[int | None] = mapped_column(BigInteger)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    resolved_by: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    resolution_note: Mapped[str | None] = mapped_column(String(500))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Payout(Base):
    """One partner's payout for one ISO week (spec §3.5): `held` with a reason and nothing posted,
    or `pending` with its `payout` entry (partner_payable → payout_clearing) until the provider
    answers `processed` or `failed` (then a `payout_reversed` entry puts the money back)."""

    __tablename__ = "payouts"
    __table_args__ = (
        CheckConstraint(_one_of("status", PAYOUT_STATUSES), name="status"),
        CheckConstraint(
            f"hold_reason IS NULL OR {_one_of('hold_reason', HOLD_REASONS)}", name="hold_reason"
        ),
        CheckConstraint("(status = 'held') = (hold_reason IS NOT NULL)", name="held"),
        CheckConstraint(_one_of("provider", PAYOUT_PROVIDERS), name="provider"),
        CheckConstraint("amount_paise > 0", name="amount_paise"),
        CheckConstraint("period_to = period_from + 6", name="period"),
        CheckConstraint(
            f"status NOT IN ({', '.join(repr(s) for s in PAYOUT_SENT)}) OR entry_id IS NOT NULL",
            name="entry_id",
        ),
        UniqueConstraint("partner_id", "week"),
        Index(None, "hub_id", "week"),
        Index(None, "status"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    # M8's partner and her hub when the row was made; no foreign keys across schemas.
    partner_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    hub_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    week: Mapped[str] = mapped_column(String(8))  # ISO week, "2027-W03"
    period_from: Mapped[date] = mapped_column(Date)  # its Monday (IST)
    period_to: Mapped[date] = mapped_column(Date)  # its Sunday
    amount_paise: Mapped[int] = mapped_column(BigInteger)
    status: Mapped[str] = mapped_column(String(16))
    hold_reason: Mapped[str | None] = mapped_column(String(24))
    provider: Mapped[str] = mapped_column(String(16))
    provider_ref: Mapped[str | None] = mapped_column(String(64), unique=True)
    # The latest `payout` entry (a retry after a failure posts a new one).
    entry_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.journal_entries.id", ondelete="RESTRICT")
    )
    # How many times the money was sent out (each a `payout` entry of its own).
    attempts: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
