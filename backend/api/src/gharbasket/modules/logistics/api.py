"""Facade of M7 Logistics: the only module other modules may import.

M1 exports and erases through it; M12 pulls `route_facts` for its analytics refresh (M12 §3.1) and
reads `today_routes` for its today board (M12 §3.3). M9 and M6 consume `PICKUP_COMPLETED` (§3.6).
M3's green-slot quote and M9's stop costs price a society against `tentative_day` (M10 §3.8).
M6 consumes `ROUTE_PUBLISHED` and orders its packing queue by `published_stop_order` (M6 §3.2).
M13's `track_order` reads `delivery_signals` (status, window, live estimate; M13 §3.1).
"""

import uuid
from datetime import date
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.logistics import privacy
from gharbasket.modules.logistics.card import DeliverySignal, delivery_signals
from gharbasket.modules.logistics.drops import StopRef, published_stop_order
from gharbasket.modules.logistics.events import PICKUP_COMPLETED, ROUTE_PUBLISHED
from gharbasket.modules.logistics.facts import RouteFact, route_facts
from gharbasket.modules.logistics.tentative import tentative_day
from gharbasket.modules.logistics.today import TodayRoutes, today_routes

__all__ = [
    "PICKUP_COMPLETED",
    "ROUTE_PUBLISHED",
    "DeliverySignal",
    "RouteFact",
    "StopRef",
    "TodayRoutes",
    "anonymise_for_user",
    "delivery_signals",
    "export_for_user",
    "open_duties_for_user",
    "published_stop_order",
    "route_facts",
    "tentative_day",
    "today_routes",
]


async def export_for_user(session: AsyncSession, user_id: uuid.UUID) -> dict[str, Any]:
    """M7's section of the user's data export (M1 §3.3), read-only: the household's deliveries
    (status, proof kind, times; no photos or codes) and, for a rider, the routes, handovers and GPS
    pings of the last 90 days."""
    return await privacy.export(session, user_id)


async def anonymise_for_user(
    session: AsyncSession, user_id: uuid.UUID, household_id: uuid.UUID | None
) -> dict[str, int]:
    """M1's purge (M1 §3.5, order 6): the rider's pings and the household's door photos and OTP
    records go; user ids on handovers, deliveries, field events, routes and vehicles are nulled
    (the order history keeps the actor kind). Returns {table: rows} for the tombstone."""
    return await privacy.anonymise(session, user_id, household_id)


async def open_duties_for_user(
    session: AsyncSession, user_id: uuid.UUID, today: date
) -> dict[str, int]:
    """M1's deletion request (M1 §3.5): her routes on the road or published from `today`
    (`rider_route`) and the bags in her hands as a captain (`captain_bags`), each with its count;
    an empty dict when she holds nothing."""
    return await privacy.open_duties(session, user_id, today)
