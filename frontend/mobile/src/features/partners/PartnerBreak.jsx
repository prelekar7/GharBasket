import { Button, Dialog, toast } from "@gharbasket/ui";
import { PauseCircleIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMyPartner, usePartnerBreak } from "@/features/partners/queries.js";

/** @typedef {"kitchen" | "rider" | "packer"} BreakKind */
/** The partner kind of a field role; captains cannot pause (M8 §3.3: the hub manager ends a captain). */
export const BREAK_KIND = /** @type {Record<string, BreakKind>} */ ({
  kitchen_partner: "kitchen",
  rider: "rider",
  packer: "packer",
});

/**
 * "You are on a break" with Resume, on every screen of the role while she is paused (M8 §3.3).
 * @param {{ kind: BreakKind }} props
 */
export function BreakBanner({ kind }) {
  const { t } = useTranslation();
  const me = useMyPartner(kind);
  const change = usePartnerBreak();
  if (me.data?.status !== "paused") return null;
  const id = me.data.id;
  return (
    <section
      role="status"
      className="flex items-center gap-3 rounded-md bg-accent-soft px-4 py-3 text-fg"
    >
      <PauseCircleIcon size={28} aria-hidden className="shrink-0" />
      <div className="flex flex-1 flex-col">
        <strong>{t("break.bannerTitle")}</strong>
        <span className="text-sm leading-5 text-fg-secondary">{t(`break.bannerBody.${kind}`)}</span>
      </div>
      <Button
        variant="primary"
        isPending={change.isPending}
        onPress={() =>
          change.mutate({ id, action: "resume" }, { onError: () => toast(t("break.failed")) })
        }
      >
        {t("break.resume")}
      </Button>
    </section>
  );
}

/**
 * "Take a break" with a confirm that says what it does. The spec's pause has no date or reason
 * (M8 §3.3): it lasts until she resumes. Shown only while she is active.
 * @param {{ kind: BreakKind }} props
 */
export function BreakButton({ kind }) {
  const { t } = useTranslation();
  const me = useMyPartner(kind);
  const change = usePartnerBreak();
  const [open, setOpen] = useState(false);
  if (me.data?.status !== "active") return null;
  const id = me.data.id;
  return (
    <>
      <Button variant="quiet" block onPress={() => setOpen(true)}>
        {t("break.take")}
      </Button>
      <Dialog
        isOpen={open}
        onOpenChange={setOpen}
        title={t("break.confirmTitle")}
        confirmLabel={t("break.confirm")}
        cancelLabel={t("break.cancel")}
        onConfirm={() =>
          change.mutate(
            { id, action: "pause" },
            { onSuccess: () => toast(t("break.paused")), onError: () => toast(t("break.failed")) },
          )
        }
      >
        <p>{t(`break.confirmBody.${kind}`)}</p>
      </Dialog>
    </>
  );
}
