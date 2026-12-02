import { describe, expect, it } from "vitest";
import { useSession } from "@/lib/session.js";
import { Route as customer } from "@/routes/_auth/_customer.jsx";
import { Route as society } from "@/routes/_auth/onboarding/society.jsx";
import { Route as auth } from "@/routes/_auth.jsx";
import { routeTree } from "@/routeTree.gen.js";

// The delete-account link sits on the onboarding screens. Those screens must stay reachable for
// someone with no household, or the guards would bounce her back before she could use it.

describe("route guards and the onboarding screens", () => {
  it("lets a signed-in customer without a household stay on an onboarding screen", async () => {
    expect(routeTree).toBeDefined();
    useSession.setState({ signedIn: true, activeRole: "customer", roles: ["customer"] });
    // The shared guard of every signed-in screen lets her in ...
    await expect(
      /** @type {any} */ (auth).options.beforeLoad({ location: { href: "/onboarding/society" } }),
    ).resolves.toBeUndefined();
    // ... and the onboarding screens hang off it directly, outside the customer shell, the one
    // that sends a person without a household back to onboarding, so nothing bounces her.
    const parent = /** @type {any} */ (society).options.getParentRoute();
    expect(parent).toBe(auth);
    expect(parent).not.toBe(customer);
    expect(/** @type {any} */ (society).options.beforeLoad).toBeUndefined();
  });
});
