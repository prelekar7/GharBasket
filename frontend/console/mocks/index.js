// Every mock handler the console knows. A new domain adds one line here (see README.md).
import { adminHandlers } from "./admin.js";
import { analyticsHandlers } from "./analytics.js";
import { billingHandlers } from "./billing.js";
import { captainsHandlers } from "./captains.js";
import { catalogHandlers } from "./catalog.js";
import { communityHandlers } from "./community.js";
import { cyclesHandlers } from "./cycles.js";
import { festivalsHandlers } from "./festivals.js";
import { franchiseHandlers } from "./franchise.js";
import { handoffsHandlers } from "./handoffs.js";
import { hubsHandlers } from "./hubs.js";
import { impactHandlers } from "./impact.js";
import { intelHandlers } from "./intel.js";
import { keptHandlers } from "./kept.js";
import { kitsHandlers } from "./kits.js";
import { logisticsHandlers } from "./logistics.js";
import { notificationsHandlers } from "./notifications.js";
import { opsBoardHandlers } from "./opsboard.js";
import { orderIssuesHandlers } from "./orderIssues.js";
import { ordersHandlers } from "./orders.js";
import { packingHandlers } from "./packing.js";
import { partnersHandlers } from "./partners.js";
import { payoutsHandlers } from "./payouts.js";
import { pickupsHandlers } from "./pickups.js";
import { plansHandlers } from "./plans.js";
import { pricesHandlers } from "./prices.js";
import { procurementHandlers } from "./procurement.js";
import { publicHandlers } from "./public.js";
import { receivingHandlers } from "./receiving.js";
import { recipesHandlers } from "./recipes.js";
import { stockHandlers } from "./stock.js";
import { teamHandlers } from "./team.js";
import { tiffinBoardHandlers } from "./tiffin-board.js";
import { vendorsHandlers } from "./vendors.js";
import { wasteHandlers } from "./waste.js";

export const handlers = [
  ...hubsHandlers,
  ...catalogHandlers,
  ...captainsHandlers,
  ...adminHandlers,
  ...analyticsHandlers,
  ...billingHandlers,
  ...communityHandlers,
  ...cyclesHandlers,
  ...festivalsHandlers,
  ...franchiseHandlers,
  ...handoffsHandlers,
  ...impactHandlers,
  ...intelHandlers,
  ...logisticsHandlers,
  ...notificationsHandlers,
  ...ordersHandlers,
  ...orderIssuesHandlers,
  ...partnersHandlers,
  ...pickupsHandlers,
  ...tiffinBoardHandlers,
  ...payoutsHandlers,
  ...plansHandlers,
  ...pricesHandlers,
  ...publicHandlers,
  ...teamHandlers,
  ...opsBoardHandlers,
  ...packingHandlers,
  ...procurementHandlers,
  ...receivingHandlers,
  ...recipesHandlers,
  ...kitsHandlers,
  ...vendorsHandlers,
  ...wasteHandlers,
  ...stockHandlers,
  ...keptHandlers,
];
