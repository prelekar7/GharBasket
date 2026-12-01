import { Button } from "@gharbasket/ui";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { DeleteAccount } from "@/features/identity/DeleteAccount.jsx";
import { LOCALES, setLocale } from "@/i18n.js";
import { useSession } from "@/lib/session.js";

const LANGUAGE_NAMES = { "en-IN": "English", "hi-IN": "हिन्दी", "mr-IN": "मराठी" };

/**
 * Language, role switch, sign out and delete account: every field role's account actions (the
 * earnings screen of captains, riders and kitchens, the packer's queue, the kitchen's error
 * screen). The customer Profile has its own rows and the same `DeleteAccount` under Privacy.
 */
export function ProfileActions() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { roles, signOut } = useSession();
  const leave = async (/** @type {boolean} */ everywhere) => {
    await signOut({ everywhere });
    navigate({ to: "/login" });
  };
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <span className="text-sm font-semibold">{t("profile.language")}</span>
        <div className="flex flex-wrap gap-2">
          {LOCALES.map((lng) => (
            <Button
              key={lng}
              variant={i18n.resolvedLanguage === lng ? "primary" : "secondary"}
              aria-pressed={i18n.resolvedLanguage === lng}
              onPress={() => setLocale(lng)}
            >
              {LANGUAGE_NAMES[lng]}
            </Button>
          ))}
        </div>
      </div>
      {roles.length > 1 && (
        <Button block onPress={() => navigate({ to: "/role" })}>
          {t("profile.switchRole")}
        </Button>
      )}
      <Button variant="quiet" block onPress={() => leave(false)}>
        {t("profile.signOut")}
      </Button>
      <Button variant="quiet" block onPress={() => leave(true)}>
        {t("profile.signOutAll")}
      </Button>
      <DeleteAccount partner />
    </section>
  );
}
