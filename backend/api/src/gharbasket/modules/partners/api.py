"""Facade of M8 Partner Network: the only module other modules may import (spec, "Facade").

M9 checks a captain through `get_partner` and builds her card from `profile_card`; M7 reads
partners at handover; M1 puts `export_for_user` into the data export and turns the events below
into roles. M12 pulls `partner_facts` and `assignment_run_facts` for its analytics refresh
(M12 §3.1). M5's weekly payouts ask `payout_eligibility` before paying a partner and read names
and hubs through `get_partners` and `partners_for_user`; a real payout provider (pilot only) would
read the bank account from `payout_account` (§3.7).
"""

import uuid
from dataclasses import dataclass
from datetime import date
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.partners import (
    applications,
    erasure,
    kyc,
    pickups,
    public,
    ratings,
    service,
    training,
)
from gharbasket.modules.partners.events import (
    APPLICATION_DECIDED,
    APPLICATION_SUBMITTED,
    ASSIGNMENT_COMPLETED,
    ASSIGNMENT_CREATED,
    ASSIGNMENT_RELEASED,
    RATING_REQUESTED,
    REINSTATED,
    SUSPENDED,
    TIFFINS_UNASSIGNED,
    VERIFIED,
)
from gharbasket.modules.partners.facts import (
    AssignmentRunFact,
    PartnerFact,
    assignment_run_facts,
    partner_facts,
)
from gharbasket.modules.partners.models import Application, Kitchen, Partner
from gharbasket.modules.partners.payouts import (
    PayoutAccount,
    PayoutEligibility,
    payout_account,
    payout_eligibility,
)
from gharbasket.modules.partners.pickups import KitchenPlace, PickupOrder, PickupRef

__all__ = [
    "APPLICATION_DECIDED",
    "APPLICATION_SUBMITTED",
    "ASSIGNMENT_COMPLETED",
    "ASSIGNMENT_CREATED",
    "ASSIGNMENT_RELEASED",
    "RATING_REQUESTED",
    "REINSTATED",
    "SUSPENDED",
    "TIFFINS_UNASSIGNED",
    "VERIFIED",
    "AssignmentRunFact",
    "KitchenPlace",
    "PartnerFact",
    "PartnerRef",
    "PayoutAccount",
    "PayoutEligibility",
    "PickupOrder",
    "PickupRef",
    "ProfileCard",
    "anonymise_for_user",
    "application_reason",
    "assignment_run_facts",
    "export_for_user",
    "get_partner",
    "get_partners",
    "kitchen_places",
    "open_duties_for_user",
    "partner_facts",
    "partner_for_user",
    "partners_for_user",
    "payout_account",
    "payout_eligibility",
    "pickup",
    "profile_card",
    "tiffin_pickups",
]


# Never in an export: the files, the encrypted number and its key, the hash, the reviewer.
KYC_PRIVATE = frozenset(
    {
        "file_keys",
        "number_enc",
        "key_version",
        "number_hash",
        "hash_version",
        "reviewed_by",
        "user_id",
    }
)


@dataclass(frozen=True)
class PartnerRef:
    id: uuid.UUID
    user_id: uuid.UUID
    kind: str
    hub_id: uuid.UUID
    status: str
    display_name: str


@dataclass(frozen=True)
class ProfileCard:
    """What customers may see of a partner: never an address, phone or KYC detail."""

    display_name: str
    photo_url: str | None


def _ref(partner: Partner) -> PartnerRef:
    return PartnerRef(
        id=partner.id,
        user_id=partner.user_id,
        kind=partner.kind,
        hub_id=partner.hub_id,
        status=partner.status,
        display_name=partner.display_name,
    )


async def get_partner(session: AsyncSession, partner_id: uuid.UUID) -> PartnerRef | None:
    partner = await session.get(Partner, partner_id)
    return None if partner is None else _ref(partner)


async def get_partners(
    session: AsyncSession, partner_ids: list[uuid.UUID]
) -> dict[uuid.UUID, PartnerRef]:
    """Several partners at once (M5's payout lists); unknown ids are left out."""
    if not partner_ids:
        return {}
    rows = await session.execute(select(Partner).where(Partner.id.in_(set(partner_ids))))
    return {partner.id: _ref(partner) for partner in rows.scalars()}


async def partners_for_user(session: AsyncSession, user_id: uuid.UUID) -> list[PartnerRef]:
    """Every partner record of a person, one per kind, whatever its status (M5's payouts and
    the earnings statement she reads herself)."""
    return [_ref(partner) for partner in await service.for_user(session, user_id)]


async def partner_for_user(
    session: AsyncSession, user_id: uuid.UUID, kind: str
) -> PartnerRef | None:
    partner = (
        await session.execute(
            select(Partner).where(Partner.user_id == user_id, Partner.kind == kind)
        )
    ).scalar_one_or_none()
    return None if partner is None else _ref(partner)


async def profile_card(session: AsyncSession, partner_id: uuid.UUID) -> ProfileCard | None:
    """The public face of a partner (M9's captain card). `photo_url` is null until a
    partner_photo upload purpose exists (§11)."""
    partner = await session.get(Partner, partner_id)
    return None if partner is None else ProfileCard(partner.display_name, None)


async def kitchen_skills(session: AsyncSession, partner_id: uuid.UUID) -> list[str] | None:
    """A kitchen's menu skills (§3.4), for M2's checks of her own menus (M2 §3.5); None without a
    kitchen."""
    kitchen = await session.get(Kitchen, partner_id)
    return None if kitchen is None else list(kitchen.skills)


async def tiffin_pickups(
    session: AsyncSession, hub_id: uuid.UUID, on_date: date, meal: str
) -> list[PickupRef]:
    """M7's tiffin routes: the hub's kitchens with tiffins to collect for a date and meal; `orders`
    are those not yet picked up, with their short codes and portions (M7 §3.7)."""
    return await pickups.tiffin_pickups(session, hub_id, on_date, meal)


async def pickup(session: AsyncSession, pickup_qr: str, hub_id: uuid.UUID) -> PickupRef:
    """M7's rider scan: the orders ready at the kitchen whose `GB1A:` code this is (`orders` is
    empty when none is ready). Raises 404 `partners.pickup_invalid` for an unknown, malformed or
    other hub's code."""
    return await pickups.pickup(session, pickup_qr, hub_id)


async def kitchen_places(
    session: AsyncSession, partner_ids: list[uuid.UUID]
) -> dict[uuid.UUID, KitchenPlace]:
    """M7's kitchen stops (§3.7): each kitchen's name, public area, address and point. M7 shows
    the address and the point only to the route's rider at pickup and to hub staff."""
    return await pickups.kitchen_places(session, partner_ids)


async def application_reason(session: AsyncSession, application_id: uuid.UUID) -> str | None:
    """Why an application was rejected (M11's notification of `partners.application_decided`;
    the event carries no text). For `resubmit`, the reasons are on the documents."""
    application = await session.get(Application, application_id)
    return None if application is None else application.reason


async def anonymise_for_user(
    session: AsyncSession, user_id: uuid.UUID, household_id: uuid.UUID | None
) -> dict[str, int]:
    """M1's purge (M1 §3.5 matrix row 5): the ratings she gave lose her user id and comment and
    keep the score; her applications, KYC documents (files due at once) and training attempts are
    deleted; her partner records and kitchen stay for the payouts and ledger, nameless and without
    address or FSSAI number (`erasure`)."""
    return await erasure.erase_for_user(session, user_id)


async def open_duties_for_user(
    session: AsyncSession, user_id: uuid.UUID, today: date
) -> dict[str, int]:
    """M1's deletion request (M1 §3.5): `kitchen_tiffins`, her kitchen's accepted, preparing or
    ready assignments from `today`, with their count; an empty dict when she has none."""
    return await erasure.open_duties(session, user_id, today)


async def export_for_user(session: AsyncSession, user_id: uuid.UUID) -> dict[str, Any]:
    """M8's section of the user's data export (M1 §3.3), read-only: her applications, her KYC
    documents as masked references with their check and review states (no files, hashes or
    encrypted numbers), her training attempts, her partner records, without staff-only fields
    (the suspension note, who decided or reviewed), the ratings she gave, and since when her
    kitchen's public page is on (§3.5)."""
    since = await public.since_for_user(session, user_id)
    return {
        "applications": [
            application.as_dict(exclude={"created_by", "decided_by", "data_source"})
            for application in await applications.for_user(session, user_id)
        ],
        "kyc_documents": [
            document.as_dict(exclude=KYC_PRIVATE)
            for document in await kyc.all_for_user(session, user_id)
        ],
        "training_attempts": [
            attempt.as_dict(exclude={"user_id"})
            for attempt in await training.attempts_for_user(session, user_id)
        ],
        "partners": [
            partner.as_dict(exclude={"suspend_note", "photo_key", "data_source"})
            for partner in await service.for_user(session, user_id)
        ],
        "ratings": [
            rating.as_dict(exclude={"user_id"})
            for rating in await ratings.given_by(session, user_id)
        ],
        "public_profile": None if since is None else {"since": since},
    }
