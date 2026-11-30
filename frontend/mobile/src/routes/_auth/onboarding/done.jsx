import { Button, MoneyText, Skeleton, StatusPill } from "@gharbasket/ui";
import { ArrowRightIcon } from "@phosphor-icons/react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { OnboardingFrame } from "@/components/OnboardingFrame.jsx";
import { useWallet } from "@/features/billing/queries.js";
import { shareInvite } from "@/features/community/invite.js";
import { useSociety } from "@/features/community/queries.js";
import { ReferralClaim } from "@/features/community/ReferralsSection.jsx";
import {
  claimErrorKey,
  isFinalClaimError,
  useClaimReferral,
  useReferrals,
} from "@/features/community/referrals.js";
import { useOnboardingDraft } from "@/features/onboarding/draft.js";
import { shortDate, timeRange, weekdayName, weekdayOf } from "@/features/subscriptions/format.js";
import { useCurrentCycle, usePreviewCycle } from "@/features/subscriptions/queries.js";

/** The brand "parchi with a tick" on kraft paper. */
function DoneMark() {
  return (
    <div
      className="grid size-18 place-items-center rounded-md bg-[var(--gb-kraft-100)]"
      aria-hidden
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="size-14 fill-none stroke-[var(--gb-ink-900)]"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6 3.5h12v16l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3z" />
        <path d="M9 8h6M9 11.5h6M9 15h3" />
        <path d="M13.6 15.1l1.1 1.1 2-2.4" className="stroke-[var(--gb-leaf-700)]" />
      </svg>
    </div>
  );
}

/**
 * You're all set: first delivery, address, wallet, and an invite (design Hf15). The household exists
 * by now, so this is where a neighbour's referral code from the invite link (`/join?ref=`) is
 * claimed, once (M9 §3.3). A refused code is explained and the field below lets the person type
 * another; with no code at all, "Have a referral code?" is offered while nobody has referred them.
 */
// @ts-expect-error route paths are untyped in JavaScript (router plugin disableTypes)
export const Route = createFileRoute("/_auth/onboarding/done")({ component: Done });

function Done() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const lang = i18n.resolvedLanguage ?? "en-IN";
  const { societyId, towerId, flat, reset, referralCode, update } = useOnboardingDraft();
  const referrals = useReferrals();
  const claim = useClaimReferral();
  const claimed = useRef(false);
  useEffect(() => {
    if (!referralCode || claimed.current) return;
    claimed.current = true;
    claim.mutate(referralCode, {
      // Dropped once answered for good; a lost connection keeps it for the field below.
      onSettled: (_d, e) => {
        if (!e || isFinalClaimError(e)) update({ referralCode: null });
      },
    });
  }, [referralCode, claim, update]);
  const current = useCurrentCycle(lang);
  // A new household has no planned week until the weekly job runs (404 → null); the preview says
  // which day and slot the first box comes, so the summary never waits on a week that isn't there.
  const preview = usePreviewCycle(lang);
  const cycle = current.data ?? preview.data;
  const settled = !current.isPending && !preview.isPending;
  const { data: society } = useSociety(societyId ?? undefined);
  const { data: wallet } = useWallet();
  const tower = society?.towers.find((tw) => tw.id === towerId);

  const invite = () =>
    shareInvite({
      societyId: societyId ?? "",
      slug: society?.slug,
      code: referrals.data?.code,
      text: t("onboarding.done.shareText", { society: society?.name ?? "" }),
      copied: t("onboarding.done.copied"),
    });

  const row = "flex items-baseline justify-between gap-3 border-b border-line py-3";
  return (
    <OnboardingFrame
      back={false}
      footer={
        <Button
          variant="primary"
          size="lg"
          block
          onPress={() => {
            reset();
            navigate({ to: "/week" });
          }}
        >
          {t("onboarding.done.cta")}
        </Button>
      }
    >
      <DoneMark />
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-[28px] leading-[34px] font-semibold text-balance">
          {cycle
            ? t("onboarding.done.title", { day: t(`days.long.d${weekdayOf(cycle.delivery_date)}`) })
            : t("onboarding.done.titleSoon")}
        </h1>
        <p className="text-fg-secondary">{t("onboarding.done.sub")}</p>
      </div>
      <dl>
        <div className={row}>
          <dt className="text-sm text-fg-secondary">{t("onboarding.done.delivery")}</dt>
          <dd className="font-semibold">
            {cycle ? (
              `${weekdayName(cycle.delivery_date, lang)} ${shortDate(cycle.delivery_date, lang)} · ${timeRange(cycle.slot, lang)}`
            ) : settled ? (
              t("onboarding.done.deliverySoon")
            ) : (
              <Skeleton className="h-5 w-32" />
            )}
          </dd>
        </div>
        <div className={row}>
          <dt className="text-sm text-fg-secondary">{t("onboarding.done.address")}</dt>
          <dd className="font-semibold">
            {[tower ? `${tower.id.toUpperCase()}-${flat}` : flat, society?.name]
              .filter(Boolean)
              .join(", ")}
          </dd>
        </div>
        <div className={row}>
          <dt className="text-sm text-fg-secondary">{t("onboarding.done.wallet")}</dt>
          <dd>
            {wallet ? (
              <MoneyText paise={wallet.balance_paise} />
            ) : (
              <Skeleton className="h-5 w-16" />
            )}
          </dd>
        </div>
      </dl>
      {society && (
        <section className="flex flex-col items-start gap-2.5 rounded-md bg-surface p-4">
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <strong className="text-lg leading-[26px]">{society.name}</strong>
            {society.status === "live" && (
              <StatusPill status="delivered">{t("onboarding.done.free")}</StatusPill>
            )}
          </div>
          <p className="text-sm leading-[22px] text-fg-secondary">{t("onboarding.done.invite")}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onPress={invite}>
              {t("onboarding.done.inviteCta")}
              <ArrowRightIcon aria-hidden size={20} weight="bold" />
            </Button>
            <Button
              variant="quiet"
              onPress={() => {
                const id = society.id;
                reset();
                navigate({ to: "/society/$societyId", params: { societyId: id } });
              }}
            >
              {t("society.title")}
            </Button>
          </div>
        </section>
      )}
      {claim.isPending && (
        <p role="status" className="text-sm text-fg-secondary">
          {t("referral.applying")}
        </p>
      )}
      {claim.isSuccess ? (
        <p role="status" className="rounded-md bg-surface p-4 text-sm leading-[22px]">
          {t("referral.applied", { points: claim.data.referee_points })}
        </p>
      ) : claim.isError ? (
        <>
          <p role="alert" className="text-sm leading-[22px] text-danger">
            {t(claimErrorKey(claim.error))}
          </p>
          {referrals.data && !referrals.data.referred_by && (
            <ReferralClaim points={referrals.data.rewards.referee_points} />
          )}
        </>
      ) : (
        referrals.data &&
        !referrals.data.referred_by &&
        !claim.isPending && <ReferralClaim points={referrals.data.rewards.referee_points} />
      )}
    </OnboardingFrame>
  );
}
