import { Button, Sheet, Skeleton, Switch, toast } from "@gharbasket/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConsent, useGiveConsent } from "@/features/identity/profile.js";
import { clockTime } from "@/features/subscriptions/format.js";
import { ApiError } from "@/lib/api.js";
import { usePrefs, useSavePrefs } from "./queries.js";

/**
 * Per category: push and WhatsApp. Quiet hours are fixed at night (M11 US-4, US-5). A WhatsApp
 * switch needs the M1 `whatsapp` consent (M11 §3.1): turning one on without it, or a save the
 * server refuses for it (403 `notifications.whatsapp_consent_required`), asks for the consent in
 * the sheet first; agreeing records it (POST /v1/consents) and then saves.
 * @param {{ open: boolean, onClose: () => void }} props
 */
export function PrefsSheet({ open, onClose }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage ?? "en-IN";
  const prefs = usePrefs();
  const save = useSavePrefs();
  const consent = useConsent("whatsapp");
  const giveConsent = useGiveConsent();
  const [draft, setDraft] = useState(prefs.data?.categories ?? []);
  /** Asking for the WhatsApp consent: the category whose switch asked, or "save" when saving did. */
  const [asking, setAsking] = useState(/** @type {string | null} */ (null));
  useEffect(() => {
    if (open && prefs.data) setDraft(prefs.data.categories);
    if (!open) setAsking(null);
  }, [open, prefs.data]);
  const set = (
    /** @type {string} */ category,
    /** @type {"push" | "whatsapp"} */ ch,
    /** @type {boolean} */ on,
  ) => {
    setDraft((d) => d.map((c) => (c.category === category ? { ...c, [ch]: on } : c)));
    if (ch === "whatsapp" && on && consent.data === false) setAsking(category);
  };

  const submit = () =>
    prefs.data &&
    save.mutate(
      { ...prefs.data, categories: draft },
      {
        onSuccess: () => {
          onClose();
          toast(t("notif.saved"));
        },
        onError: (e) =>
          e instanceof ApiError && e.code === "notifications.whatsapp_consent_required"
            ? setAsking("save")
            : toast(t("profile.saveFailed")),
      },
    );

  const agree = () =>
    giveConsent.mutate("whatsapp", {
      onSuccess: () => {
        const then = asking;
        setAsking(null);
        if (then === "save") submit();
      },
      onError: () => toast(t("notif.waConsent.failed")),
    });

  /** "Not now": the switch that asked goes back off; after a refused save, every WhatsApp switch does. */
  const decline = () => {
    setDraft((d) =>
      d.map((c) => (asking === "save" || c.category === asking ? { ...c, whatsapp: false } : c)),
    );
    setAsking(null);
  };

  if (asking)
    return (
      <Sheet
        open={open}
        onOpenChange={(o) => !o && onClose()}
        title={t("notif.waConsent.title")}
        footer={
          <>
            <Button size="lg" onPress={decline}>
              {t("notif.waConsent.notNow")}
            </Button>
            <Button variant="primary" size="lg" isPending={giveConsent.isPending} onPress={agree}>
              {t("notif.waConsent.agree")}
            </Button>
          </>
        }
      >
        <p className="m-0 text-base text-fg-secondary">{t("notif.waConsent.body")}</p>
      </Sheet>
    );

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("notif.settings")}
      description={
        prefs.data
          ? t("notif.quiet", {
              from: clockTime(prefs.data.quiet_start, lang),
              to: clockTime(prefs.data.quiet_end, lang),
            })
          : undefined
      }
      footer={
        <Button
          variant="primary"
          size="lg"
          block
          isPending={save.isPending}
          onPress={() => {
            // Known to be missing: ask before the server refuses.
            if (draft.some((c) => c.whatsapp) && consent.data === false) setAsking("save");
            else submit();
          }}
        >
          {t("profile.edit.save")}
        </Button>
      }
    >
      {prefs.isPending ? (
        <Skeleton lines={5} />
      ) : (
        <div className="flex flex-col gap-3">
          {draft.map((c) => (
            <fieldset
              key={c.category}
              className="m-0 flex flex-col border-0 border-b border-line p-0 pb-2"
            >
              <legend className="mb-1 p-0 font-semibold">{t(`notif.cat.${c.category}`)}</legend>
              <Switch
                label={t("notif.push")}
                isSelected={c.push}
                onChange={(on) => set(c.category, "push", on)}
              />
              <Switch
                label={t("notif.whatsapp")}
                description={t("notif.whatsappNote")}
                isSelected={c.whatsapp}
                onChange={(on) => set(c.category, "whatsapp", on)}
              />
            </fieldset>
          ))}
        </div>
      )}
    </Sheet>
  );
}
