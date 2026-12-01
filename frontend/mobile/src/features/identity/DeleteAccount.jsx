import { Button, Dialog, formatPaise, Sheet, toast } from "@gharbasket/ui";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { shortDate } from "@/features/subscriptions/format.js";
import { ApiError } from "@/lib/api.js";
import { useSession } from "@/lib/session.js";
import { DUTY_KINDS, useDeleteAccount } from "./profile.js";

/** @typedef {{ kind: string, count: number }} Duty */

/**
 * "Delete my account" (M1 §3.5, DPDP; Google Play's in-app deletion): the same confirmation,
 * grace period and "sign in again to keep it" for every role. Customers find it under Profile →
 * Privacy, partners on their earnings screen (packers on the queue) with the other account
 * actions. The server may answer:
 * - 409 `identity.deletion_blocked_open_duties`: a partner still holds a route, bags, tiffins or a
 *   bag being packed; the sheet lists them and nothing is deleted;
 * - 403 `identity.fresh_otp_required`: the sign-in is older than 5 minutes; she signs in again
 *   with a new code and comes back to this screen to delete;
 * - 409 `identity.staff_account`: an admin removes staff roles first.
 *
 * Someone who signed in but never finished sign-up (no household yet) is always sent back to
 * onboarding by the route guards, so every onboarding screen offers this too (`onboarding`): a
 * small quiet link and a text that does not talk about a box she never had. The server needs no
 * household or partner record for it. After a stale code she signs in again and lands back on the
 * onboarding screen she was on (or the first one, as the draft is cleared on sign-out).
 * @param {{ partner?: boolean, onboarding?: boolean, ask?: boolean }} props `partner`: the
 *   partner text (earnings still paid) instead of the customer's (box stops, wallet refunded).
 *   `onboarding`: the small link and the text for someone who has not finished signing up. `ask`:
 *   open the question at once (Profile's `?delete=1`, from the /delete-account link).
 */
export function DeleteAccount({ partner = false, onboarding = false, ask = false }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const signOut = useSession((s) => s.signOut);
  const deleteAccount = useDeleteAccount();
  const [step, setStep] = useState(
    /** @type {"confirm" | "reauth" | "blocked" | null} */ (ask ? "confirm" : null),
  );
  const [duties, setDuties] = useState(/** @type {Duty[]} */ ([]));
  const lang = i18n.resolvedLanguage ?? "en-IN";

  /** A dialog that closes itself goes back to nothing, unless its answer already moved on. */
  const closed = (/** @type {typeof step} */ from) => (/** @type {boolean} */ open) => {
    if (!open) setStep((s) => (s === from ? null : s));
  };

  const remove = () =>
    deleteAccount.mutate(undefined, {
      onSuccess: async (r) => {
        toast(t("profile.deleted", { date: shortDate(r.purge_on, lang) }));
        if (r.wallet_refund)
          toast(t("profile.deletedRefund", { amount: formatPaise(r.wallet_refund.amount_paise) }));
        // The server has already signed out every device; this only clears the phone.
        await signOut();
        navigate({ to: "/login" });
      },
      onError: (e) => {
        if (e instanceof ApiError && e.code === "identity.deletion_blocked_open_duties") {
          setDuties(/** @type {Duty[]} */ (e.extra.duties ?? []));
          setStep("blocked");
        } else if (e instanceof ApiError && e.code === "identity.fresh_otp_required") {
          setStep("reauth");
        } else if (e instanceof ApiError && e.code === "identity.staff_account") {
          toast(t("profile.deleteStaff"));
        } else {
          toast(t("profile.saveFailed"));
        }
      },
    });

  // A new code proves the phone; the sign-in brings her back here to tap Delete again.
  const signInAgain = async () => {
    await signOut();
    navigate({ to: "/login", search: { next: pathname } });
  };

  return (
    <>
      <Button
        variant={onboarding ? "quiet" : "danger"}
        block
        className={onboarding ? "text-fg-secondary underline" : undefined}
        isPending={deleteAccount.isPending}
        onPress={() => setStep("confirm")}
      >
        {t("profile.delete")}
      </Button>

      <Dialog
        title={t("profile.deleteTitle")}
        confirmLabel={t("profile.deleteConfirm")}
        cancelLabel={t("profile.keep")}
        tone="danger"
        isOpen={step === "confirm"}
        onOpenChange={closed("confirm")}
        onConfirm={remove}
      >
        {t(
          onboarding
            ? "profile.deleteOnboardingBody"
            : partner
              ? "profile.deletePartnerBody"
              : "profile.deleteBody",
        )}
      </Dialog>

      <Dialog
        title={t("profile.deleteReauth.title")}
        confirmLabel={t("profile.deleteReauth.confirm")}
        cancelLabel={t("profile.keep")}
        isOpen={step === "reauth"}
        onOpenChange={closed("reauth")}
        onConfirm={signInAgain}
      >
        {t("profile.deleteReauth.body")}
      </Dialog>

      <Sheet
        open={step === "blocked"}
        onOpenChange={closed("blocked")}
        title={t("profile.deleteBlocked.title")}
        description={t("profile.deleteBlocked.lead")}
        footer={
          <Button variant="primary" size="lg" block onPress={() => setStep(null)}>
            {t("profile.deleteBlocked.ok")}
          </Button>
        }
      >
        <ul className="flex flex-col">
          {duties.map((d) => (
            <li key={d.kind} className="border-b border-line py-2.5">
              {t(
                DUTY_KINDS.includes(d.kind)
                  ? `profile.deleteBlocked.${d.kind}`
                  : "profile.deleteBlocked.other",
                { n: d.count },
              )}
            </li>
          ))}
        </ul>
      </Sheet>
    </>
  );
}
