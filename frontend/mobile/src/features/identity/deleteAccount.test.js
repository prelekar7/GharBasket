import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { HOME_BY_ROLE, useSession } from "@/lib/session.js";
import { Route } from "@/routes/_auth/delete-account.jsx";
import { DELETE_ACCOUNT_PATH, deleteSearch } from "./profile.js";

/** Where /delete-account sends someone signed in with this role. @param {string | null} role */
const target = (role) => {
  useSession.setState({ activeRole: /** @type {any} */ (role) });
  try {
    /** @type {any} */ (Route.options).beforeLoad();
  } catch (e) {
    expect(isRedirect(e)).toBe(true);
    return /** @type {any} */ (e).options;
  }
  throw new Error("no redirect");
};

describe("/delete-account (Google Play's account deletion link)", () => {
  it("opens a customer's Profile with the delete question", () => {
    expect(DELETE_ACCOUNT_PATH).toBe("/delete-account");
    const to = target("customer");
    expect(to.to).toBe("/profile");
    expect(deleteSearch(to.search)).toEqual({ delete: 1 });
  });

  it.each(["captain", "kitchen_partner", "rider", "packer"])(
    "lands a %s on their own home",
    (role) => {
      expect(target(role)).toMatchObject({
        to: HOME_BY_ROLE[/** @type {"rider"} */ (role)],
      });
    },
  );
});

describe("deleteSearch", () => {
  it("asks only for delete=1, however the URL spelled it", () => {
    for (const value of [1, "1", true])
      expect(deleteSearch({ delete: value })).toEqual({ delete: 1 });
    for (const value of [undefined, 0, "0", "yes", null])
      expect(deleteSearch({ delete: value })).toEqual({});
    expect(deleteSearch({ delete: 1, other: "x" })).toEqual({ delete: 1 });
  });
});
