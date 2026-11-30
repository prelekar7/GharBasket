"""Shortages today (spec §3.6): the products the hub cannot cover for a date's packing lines, the
bags the gap falls on and what each family's rule allows there. A read only: the packer still
records a shortage bag by bag (§3.2), whose checks apply again at that moment.
"""

import uuid
from collections import defaultdict
from collections.abc import Collection
from datetime import UTC, date, datetime, time
from decimal import ROUND_FLOOR, Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.catalog import api as catalog_api
from gharbasket.modules.community import api as community_api
from gharbasket.modules.hub_ops import packing, procurement, stock
from gharbasket.modules.hub_ops.models import InventoryLot, PackingLine, PackingTask
from gharbasket.modules.hub_ops.schemas import (
    PackingStep,
    PackingSubstitute,
    ShortagesOut,
    ShortBag,
    ShortItem,
)
from gharbasket.modules.identity import api as identity_api
from gharbasket.modules.orders import api as orders_api
from gharbasket.platform.locale import Language, localised

Step = tuple[int, str]  # (step_qty, step_unit)
ZERO = Decimal(0)


def _steps(ops_qty: Decimal, step: Step) -> int:
    """Whole steps in a quantity of the operations unit (§3.3's conversion)."""
    per = procurement.OPS_UNIT[step[1]][1]
    return int((ops_qty * per / step[0]).to_integral_value(ROUND_FLOOR))


async def _stock(
    session: AsyncSession,
    hub_id: uuid.UUID,
    product_ids: Collection[uuid.UUID],
    cutoff: datetime,
    drawn: dict[tuple[uuid.UUID, str], Decimal],
) -> dict[tuple[uuid.UUID, str], Decimal]:
    """By (product, unit): grade A and B lots on hand that are not past their best-before, plus
    what tasks already drawn down took (`drawn`)."""
    rows = await session.execute(
        select(InventoryLot.product_id, InventoryLot.unit, func.sum(InventoryLot.qty_on_hand))
        .where(
            InventoryLot.hub_id == hub_id,
            InventoryLot.product_id.in_(product_ids),
            InventoryLot.grade.in_(stock.DRAWN_GRADES),
            InventoryLot.qty_on_hand > 0,
            InventoryLot.best_before > cutoff,
        )
        .group_by(InventoryLot.product_id, InventoryLot.unit)
    )
    ops: dict[tuple[uuid.UUID, str], Decimal] = defaultdict(Decimal)
    for product_id, unit, qty in rows.all():
        ops[(product_id, unit)] += qty
    for key, qty in drawn.items():
        if key[0] in product_ids:
            ops[key] += qty
    return ops


async def _have(
    session: AsyncSession,
    hub_id: uuid.UUID,
    steps: dict[uuid.UUID, Step],
    cutoff: datetime,
    drawn: dict[tuple[uuid.UUID, str], Decimal],
) -> dict[uuid.UUID, int | None]:
    """Steps of each product the hub has (`_stock`). None when the step does not convert: its
    unit is unknown, or stock of the product is counted in another unit."""
    ops = await _stock(session, hub_id, steps.keys(), cutoff, drawn)
    have: dict[uuid.UUID, int | None] = {}
    for product_id, step in steps.items():
        known = procurement.OPS_UNIT.get(step[1])
        mine = {unit: qty for (p, unit), qty in ops.items() if p == product_id and qty > 0}
        if known is None or any(unit != known[0] for unit in mine):
            have[product_id] = None
        else:
            have[product_id] = _steps(mine.get(known[0], Decimal(0)), step)
    return have


async def _kit_have(
    session: AsyncSession,
    hub_id: uuid.UUID,
    kits: dict[uuid.UUID, list[procurement.KitPart]],
    taken: dict[uuid.UUID, int],
    step_of: dict[uuid.UUID, Step],
    cutoff: datetime,
    drawn: dict[tuple[uuid.UUID, str], Decimal],
) -> dict[uuid.UUID, int | None]:
    """Packs of each kit its ingredients cover (§3.7): each ingredient's stock (`_stock`) less what
    the date's own lines of it take (they were sold as themselves), the kits then served in
    product id order, each taking the packs its lines still need. None for a kit with no
    ingredient that converts."""
    parts = {x.product_id for found in kits.values() for x in found}
    free = await _stock(session, hub_id, parts, cutoff, drawn)
    for product_id in parts & taken.keys() - kits.keys():
        if product_id in step_of and step_of[product_id][1] in procurement.OPS_UNIT:
            step = step_of[product_id]
            unit = procurement.OPS_UNIT[step[1]][0]
            free[(product_id, unit)] -= procurement.to_ops(taken[product_id], *step)
    have: dict[uuid.UUID, int | None] = {}
    for kit_id in sorted(kits, key=str):
        if not kits[kit_id]:
            have[kit_id] = None
            continue
        packs = min(
            int((max(ZERO, free[(x.product_id, x.unit)]) / x.qty).to_integral_value(ROUND_FLOOR))
            for x in kits[kit_id]
        )
        have[kit_id] = packs
        for x in kits[kit_id]:
            free[(x.product_id, x.unit)] -= min(packs, taken.get(kit_id, 0)) * x.qty
    return have


async def read(session: AsyncSession, hub_id: uuid.UUID, day: date, lang: Language) -> ShortagesOut:
    now = datetime.now(UTC)
    tasks = list(
        await session.scalars(
            select(PackingTask)
            .where(PackingTask.hub_id == hub_id, PackingTask.delivery_date == day)
            .order_by(PackingTask.seq.desc())  # the end of the queue first
        )
    )
    lines: dict[uuid.UUID, list[PackingLine]] = defaultdict(list)
    if tasks:
        rows = await session.scalars(
            select(PackingLine).where(
                PackingLine.task_id.in_([t.id for t in tasks]), PackingLine.carried.is_(False)
            )
        )
        for line in rows:
            lines[line.task_id].append(line)

    needed: dict[uuid.UUID, int] = defaultdict(int)
    # What the lines still take off the shelves, by the product that goes in the bag: a line's
    # steps less those reported short, or a substituted line's steps of its substitute. The bags
    # the gap falls on and a substitute's free stock follow this, not `needed`, so a shortage
    # the packer already recorded is not laid on a second bag.
    taken: dict[uuid.UUID, int] = defaultdict(int)
    step_of: dict[uuid.UUID, Step] = {}
    for task in tasks:
        for line in lines[task.id]:
            needed[line.product_id] += line.qty
            step_of.setdefault(line.product_id, (line.step_qty, line.step_unit))
            if line.substitute_product_id is not None:
                taken[line.substitute_product_id] += line.qty
            else:
                taken[line.product_id] += line.qty - line.short_qty
    cutoff = now if day == now.astimezone(packing.IST).date() else _start_of(day)
    drawn = await stock.drawn_picks(session, hub_id, day)
    kits = await procurement.kit_parts(session, list(step_of))
    plain = {p: step for p, step in step_of.items() if p not in kits}
    have = await _have(session, hub_id, plain, cutoff, drawn)
    have |= await _kit_have(session, hub_id, kits, taken, step_of, cutoff, drawn)

    def is_reported(line: PackingLine) -> bool:
        return line.short_qty > 0 or line.substitute_product_id is not None

    short_by = {p: max(0, needed[p] - h) if (h := have[p]) is not None else 0 for p in step_of}
    gap = {p: max(0, taken[p] - h) if (h := have[p]) is not None else 0 for p in step_of}
    reported_products = {ln.product_id for t in tasks for ln in lines[t.id] if is_reported(ln)}
    listed = sorted(p for p in step_of if short_by[p] > 0 or p in reported_products)
    if not listed:
        return ShortagesOut(hub_id=hub_id, date=day, as_of=now, items=[])

    # Which lines fall in the gap: open (nothing short or substituted) lines, last bag first,
    # until their open steps cover what is still short, and which lines are already reported.
    open_at: dict[uuid.UUID, list[tuple[PackingTask, PackingLine]]] = {}
    reported_at: dict[uuid.UUID, list[tuple[PackingTask, PackingLine]]] = {}
    for product_id in listed:
        covered, chosen = 0, []
        for task in tasks:
            if covered >= gap[product_id]:
                break
            if task.status == "packed":
                continue
            for line in lines[task.id]:
                free = line.qty - line.picked_qty - line.short_qty
                if (
                    line.product_id == product_id
                    and not is_reported(line)
                    and free > 0
                    and covered < gap[product_id]
                ):
                    chosen.append((task, line))
                    covered += free
        open_at[product_id] = chosen
        reported_at[product_id] = [
            (task, line)
            for task in tasks
            for line in lines[task.id]
            if line.product_id == product_id and is_reported(line)
        ]

    # One read of the date's orders with their lines (as the tasks were built), not one per bag.
    on_date = await orders_api.orders_for_delivery(
        session,
        hub_id,
        day,
        statuses=orders_api.SOLD + orders_api.NOT_SOLD,
        kinds=packing.PACKED_KINDS,
    )
    summaries = {s.order.id: s for s in on_date}
    for product_id in listed:
        open_at[product_id] = [(t, ln) for t, ln in open_at[product_id] if t.order_id in summaries]
        reported_at[product_id] = [
            (t, ln) for t, ln in reported_at[product_id] if t.order_id in summaries
        ]
    shown = {t.id: t for p in listed for t, _ in open_at[p] + reported_at[p]}.values()
    prefs = await identity_api.shortage_preferences(
        session, {summaries[t.order_id].order.household_id for t in shown}
    )
    societies = await community_api.society_labels(session, list({t.society_id for t in shown}))

    # Substitutes: the catalog's list per short product, with today's prices and their stock.
    candidates = {
        p: await catalog_api.substitute_ids(session, p, hub_id) for p in listed if open_at[p]
    }
    packed_subs = {
        line.substitute_product_id
        for p in listed
        for _, line in reported_at[p]
        if line.substitute_product_id
    }
    wanted = set(listed) | packed_subs | {s for ids in candidates.values() for s in ids}
    products = await catalog_api.stock_products(session, list(wanted))
    prices = {
        p: lp.price_paise
        for p, lp in (await catalog_api.line_products(session, list(wanted), hub_id)).items()
    }
    sub_steps = {
        s: (products[s].step_qty, products[s].step_unit)
        for ids in candidates.values()
        for s in ids
        if s in products
    }
    # A substitute's free stock: what the day has of it less what the date's lines already take
    # (its own orders and the bags it went into), so a product that is short itself, or whose
    # stock is spoken for, is not offered.
    left = {
        s: None if n is None else n - taken.get(s, 0)
        for s, n in (await _have(session, hub_id, sub_steps, cutoff, drawn)).items()
    }

    def step_out(step: Step) -> PackingStep:
        return PackingStep(
            qty=step[0], unit=step[1], label=catalog_api.step_label(step[0], step[1], lang)
        )

    def substitute_out(product_id: uuid.UUID) -> PackingSubstitute | None:
        product = products.get(product_id)
        if product is None:
            return None
        return PackingSubstitute(
            product_id=product.id,
            slug=product.slug,
            name=localised(product.names, lang),
            step=step_out((product.step_qty, product.step_unit)),
        )

    def bag(
        task: PackingTask,
        line: PackingLine,
        qty: int,
        outcome: str,
        substitute: PackingSubstitute | None,
        refund: int,
    ) -> ShortBag:
        return ShortBag(
            task_id=task.id,
            bag_qr=packing.bag_qr(task.order_id),
            society=societies[task.society_id].name if task.society_id in societies else "",
            flat_label=packing.flat_label_of(task, societies.get(task.society_id)),
            qty=qty,
            outcome=outcome,  # pyright: ignore[reportArgumentType]
            substitute=substitute,
            refund_paise=refund,
        )

    def paid(task: PackingTask, line: PackingLine) -> int:
        """The unit price the household paid for the line (the substitute's, once swapped)."""
        found = next(
            (
                ln
                for ln in summaries[task.order_id].lines
                if line.product_id in (ln.product_id, ln.substituted_from)
            ),
            None,
        )
        return 0 if found is None else found.unit_price_paise

    def on_order(task: PackingTask) -> set[uuid.UUID]:
        out: set[uuid.UUID] = set()
        for ln in summaries[task.order_id].lines:
            out.add(ln.product_id)
            if ln.substituted_from is not None:
                out.add(ln.substituted_from)
        return out

    items: list[ShortItem] = []
    for product_id in listed:
        bags: list[ShortBag] = []
        for task, line in open_at[product_id]:
            price = paid(task, line)
            household = summaries[task.order_id].order.household_id
            qty = line.qty - line.picked_qty - line.short_qty
            outcome, substitute, refund = "refund", None, qty * price
            if line.picked_qty == 0 and prefs[household] != "refund":
                ordered = on_order(task)
                for sid in candidates.get(product_id, []):
                    cost, room = prices.get(sid), left.get(sid)
                    if (
                        sid in ordered
                        or cost is None
                        or cost > price
                        or room is None
                        or room < line.qty
                    ):
                        continue
                    found = substitute_out(sid)
                    if found is None:
                        continue
                    left[sid] = room - line.qty
                    outcome, substitute, qty = "substitute", found, line.qty
                    refund = line.qty * (price - cost)
                    break
            bags.append(bag(task, line, qty, outcome, substitute, refund))
        reported: list[ShortBag] = []
        for task, line in reported_at[product_id]:
            price = paid(task, line)
            if line.substitute_product_id is None:
                reported.append(
                    bag(task, line, line.short_qty, "refund", None, line.short_qty * price)
                )
                continue
            was = prices.get(line.product_id)
            refund = 0 if was is None else line.qty * max(0, was - price)
            reported.append(
                bag(
                    task,
                    line,
                    line.qty,
                    "substitute",
                    substitute_out(line.substitute_product_id),
                    refund,
                )
            )
        product = products.get(product_id)
        items.append(
            ShortItem(
                product_id=product_id,
                slug=product.slug if product else "",
                name=localised(product.names, lang) if product else "",
                step=step_out(step_of[product_id]),
                needed=needed[product_id],
                received=have[product_id],
                short_by=short_by[product_id],
                bags=bags,
                reported=reported,
            )
        )
    items.sort(key=lambda i: (-i.short_by, i.name.casefold(), str(i.product_id)))
    return ShortagesOut(hub_id=hub_id, date=day, as_of=now, items=items)


def _start_of(day: date) -> datetime:
    return datetime.combine(day, time(), packing.IST)
