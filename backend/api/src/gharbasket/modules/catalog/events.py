"""Outbox events published by M2 Catalog & Pricing, named `catalog.<event>` (spec §5)."""

PRICES_PUBLISHED = "catalog.prices_published"
# { product_id, changed: [fields], active } on every create or update (§3.3).
PRODUCT_CHANGED = "catalog.product_changed"
# { recipe_id, changed: [fields], active }; M10's planner catalog cache drops the recipe.
RECIPE_CHANGED = "catalog.recipe_changed"
# { menu_id, partner_id, hub_id, date, meal, status } on approve, send-back and reopen (§3.4);
# M11 can tell the kitchen later (no template in v1).
TIFFIN_MENU_DECIDED = "catalog.tiffin_menu_decided"
# { menu_id, partner_id, hub_id, date, meal, version } when a kitchen creates or edits her menu
# (§3.5); M11 can tell the hub's reviewers later (no template in v1).
TIFFIN_MENU_SUBMITTED = "catalog.tiffin_menu_submitted"
# { menu_id, partner_id, hub_id, date, meal, was } when a kitchen withdraws her menu (§3.5).
TIFFIN_MENU_WITHDRAWN = "catalog.tiffin_menu_withdrawn"
