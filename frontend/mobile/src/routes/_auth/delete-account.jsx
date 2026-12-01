import { createFileRoute, redirect } from "@tanstack/react-router";
import { HOME_BY_ROLE, useSession } from "@/lib/session.js";

/**
 * app.gharbasket.co.in/delete-account, linked from gharbasket.co.in/delete-account (Google Play's
 * data safety form). `_auth` signs the person in first (and back here through `next`), then a
 * customer lands on Profile with the "Delete your account?" question open; any other role lands on
 * its own home, where its profile has Delete account.
 */
// @ts-expect-error route paths are untyped in JavaScript (router plugin disableTypes)
export const Route = createFileRoute("/_auth/delete-account")({
  beforeLoad: () => {
    const role = useSession.getState().activeRole;
    if (role === "customer") throw redirect({ to: "/profile", search: { delete: 1 } });
    throw redirect({ to: role ? HOME_BY_ROLE[role] : "/" });
  },
});
