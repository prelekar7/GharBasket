import {
  Button,
  Dialog,
  IconButton,
  OrderTimeline,
  RadioCards,
  Skeleton,
  TextField,
  toast,
} from "@gharbasket/ui";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScreenError } from "@/components/ScreenError.jsx";
import {
  cleanName,
  isNameRefused,
  isValidName,
  NAME_MAX,
} from "@/features/partners/displayName.js";
import { useApply, useMyApplication, useWithdrawApplication } from "@/features/partners/queries.js";
import { shortDate } from "@/features/subscriptions/format.js";
import { useSession } from "@/lib/session.js";

/** @typedef {import("@/features/partners/queries.js").PartnerKind} PartnerKind */
const KINDS = /** @type {PartnerKind[]} */ (["captain", "kitchen", "rider", "packer"]);

/** Become a partner: pick a role, see what happens next, apply (design HcPartner, M8, W7). */
// @ts-expect-error route paths are untyped in JavaScript (router plugin disableTypes)
export const Route = createFileRoute("/_auth/_customer/partner")({
  validateSearch: (/** @type {Record<string, unknown>} */ s) => ({
    role: KINDS.includes(/** @type {PartnerKind} */ (s.role))
      ? /** @type {PartnerKind} */ (s.role)
      : undefined,
  }),
  component: Partner,
});

/** Where an applicant may still withdraw (M8 §3.1). */
const WITHDRAWABLE = ["applied", "kyc_pending", "training"];
const STEPS = ["apply", "kyc", "training", "verified"];
/** Which step an application is on (M8 §3.1); rejected shows as a problem at KYC. */
const STEP_OF = /** @type {Record<string, number>} */ ({
  applied: 1,
  kyc_pending: 1,
  rejected: 1,
  training: 2,
  verified: 4,
});

function Partner() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const navigate = useNavigate();
  const lang = i18n.resolvedLanguage ?? "en-IN";
  const { role } = Route.useSearch();
  const [kind, setKind] = useState(/** @type {PartnerKind} */ (role ?? "captain"));
  const application = useMyApplication();
  const apply = useApply();
  const withdraw = useWithdrawApplication();
  const [withdrawing, setWithdrawing] = useState(false);
  // The name customers see; starts from the profile name, which a new user may not have set.
  const profileName = useSession((s) => s.user?.name);
  const [name, setName] = useState(/** @type {string | null} */ (null));
  const [refused, setRefused] = useState(false);
  const shownName = name ?? profileName ?? "";
  const nameInvalid = refused || (name !== null && !isValidName(name));

  const header = (
    <header className="-ml-3 flex items-center gap-1">
      <IconButton
        label={t("onboarding.back")}
        variant="quiet"
        onPress={() => router.history.back()}
      >
        <ArrowLeftIcon size={24} />
      </IconButton>
      <h1 className="font-display text-[28px] leading-[34px] font-semibold">
        {t("partner.title")}
      </h1>
    </header>
  );
  if (application.isPending)
    return (
      <div className="flex flex-col gap-4">
        {header}
        <Skeleton lines={8} />
      </div>
    );
  if (application.isError)
    return (
      <div className="flex flex-col gap-4">
        {header}
        <ScreenError onRetry={() => application.refetch()} />
      </div>
    );

  // A rejected or withdrawn application is final: the person may apply again with a new one.
  const last = application.data;
  const app = last && !["rejected", "withdrawn"].includes(last.status) ? last : null;
  const at = app ? (STEP_OF[app.status] ?? 1) : last?.status === "rejected" ? 1 : 0;
  const steps = STEPS.map((s, i) => ({
    label: t(`partner.steps.${s}`),
    state: /** @type {"done" | "current" | "issue" | "todo"} */ (
      i < at ? "done" : i === at ? (last?.status === "rejected" ? "issue" : "current") : "todo"
    ),
  }));

  return (
    <div className="flex min-h-[calc(100dvh-160px)] flex-col gap-3">
      {header}
      {app ? (
        <p className="text-sm leading-[22px] text-fg-secondary">
          {t(app.next_step === "review" ? "partner.inReview" : "partner.applied", {
            role: t(`partner.roles.${app.kind}.title`),
            date: shortDate(app.submitted_at.slice(0, 10), lang),
          })}
        </p>
      ) : (
        <>
          {last?.status === "rejected" && (
            <p className="text-sm leading-[22px] text-fg-secondary">
              {t("partner.rejected", { role: t(`partner.roles.${last.kind}.title`) })}
              {last.reason ? ` ${last.reason}` : ""}
            </p>
          )}
          <p className="text-sm leading-[22px] text-fg-secondary">{t("partner.intro")}</p>
          {/* Compact cards, as in the design, so the steps and the button fit on one screen. */}
          <div className="[&_label]:min-h-0 [&_label]:py-2">
            <RadioCards
              label={t("partner.title")}
              value={kind}
              onChange={(v) => setKind(/** @type {PartnerKind} */ (v))}
              options={KINDS.map((value) => ({
                value,
                title: t(`partner.roles.${value}.title`),
                description: t(`partner.roles.${value}.body`),
              }))}
            />
          </div>
          <TextField
            label={t("partner.nameLabel")}
            description={t("partner.nameHelp")}
            autoComplete="name"
            maxLength={NAME_MAX}
            value={shownName}
            onChange={(v) => {
              setName(v);
              setRefused(false);
            }}
            isInvalid={nameInvalid}
            errorMessage={t("partner.nameInvalid")}
          />
        </>
      )}
      <section className="flex flex-col gap-2 rounded-md bg-surface px-4 py-3">
        <strong>{t("partner.nextTitle")}</strong>
        <OrderTimeline
          steps={steps}
          label={t("partner.nextTitle")}
          labels={{
            done: t("orders.tl.done"),
            current: t("orders.tl.current"),
            issue: t("orders.tl.issue"),
            todo: t("orders.tl.todo"),
          }}
        />
      </section>
      {app?.next_step === "documents" && (
        <div className="mt-auto">
          <Button
            variant="primary"
            size="lg"
            block
            onPress={() => navigate({ to: "/partner/documents" })}
          >
            {t("partner.docsCta")}
          </Button>
        </div>
      )}
      {(app?.next_step === "training" || app?.next_step === "review") && (
        <div className="mt-auto">
          <Button variant="primary" size="lg" block onPress={() => navigate({ to: "/training" })}>
            {t("partner.trainingCta")}
          </Button>
        </div>
      )}
      {app && WITHDRAWABLE.includes(app.status) && (
        <div className={app.next_step ? "" : "mt-auto"}>
          <Button variant="quiet" block onPress={() => setWithdrawing(true)}>
            {t("partner.withdraw")}
          </Button>
          <Dialog
            isOpen={withdrawing}
            onOpenChange={setWithdrawing}
            tone="danger"
            title={t("partner.withdrawTitle", { role: t(`partner.roles.${app.kind}.title`) })}
            confirmLabel={t("partner.withdrawConfirm")}
            cancelLabel={t("partner.withdrawCancel")}
            onConfirm={() =>
              withdraw.mutate(app.id, {
                onSuccess: () => toast(t("partner.withdrawn")),
                onError: () => toast(t("partner.withdrawFailed")),
              })
            }
          >
            <p>{t("partner.withdrawBody")}</p>
          </Dialog>
        </div>
      )}
      {!app && (
        <div className="mt-auto">
          <Button
            variant="primary"
            size="lg"
            block
            isPending={apply.isPending}
            onPress={() => {
              if (!isValidName(shownName)) {
                setName(cleanName(shownName));
                return;
              }
              // The server fills the society (a captain's own) or the hub from the household.
              apply.mutate(
                { kind, displayName: shownName },
                {
                  onSuccess: () => toast(t("partner.sent")),
                  onError: (e) => {
                    if (isNameRefused(e)) setRefused(true);
                    toast(t(isNameRefused(e) ? "partner.nameInvalid" : "partner.failed"));
                  },
                },
              );
            }}
          >
            {t("partner.cta", { role: t(`partner.roles.${kind}.title`) })}
          </Button>
        </div>
      )}
    </div>
  );
}
