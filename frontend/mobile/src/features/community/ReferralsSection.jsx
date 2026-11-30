import { Button, StatusPill, TextField, toast } from "@gharbasket/ui";
import { CopyIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { shortDate } from "@/features/subscriptions/format.js";
import { cleanReferralCode } from "./join.js";
import { claimErrorKey, useClaimReferral, useReferrals } from "./referrals.js";

/**
 * "Have a referral code?": a neighbour's code typed by hand, for someone who did not come in through
 * a link (M9 §3.3; the claim needs a household and the first 14 days). Shown only while the caller
 * has not been referred. A refused code says why, in words; it is never matched by its text.
 * @param {{ points: number, onClaimed?: () => void }} props `points` is what the neighbour earns on a first box
 */
export function ReferralClaim({ points, onClaimed }) {
  const { t } = useTranslation();
  const claim = useClaimReferral();
  const [typed, setTyped] = useState("");
  const code = cleanReferralCode(typed);

  if (claim.isSuccess)
    return (
      <p role="status" className="rounded-md bg-surface p-4 text-sm leading-[22px]">
        {t("referral.applied", { points: claim.data.referee_points })}
      </p>
    );
  return (
    <form
      className="flex flex-col gap-2 rounded-md bg-surface p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (code) claim.mutate(code, { onSuccess: onClaimed });
      }}
    >
      <strong>{t("referral.have")}</strong>
      <p className="text-sm leading-[22px] text-fg-secondary">
        {t("referral.haveBody", { points })}
      </p>
      <TextField
        label={t("referral.codeLabel")}
        autoComplete="off"
        maxLength={16}
        value={typed}
        onChange={(v) => {
          setTyped(v.toUpperCase());
          if (claim.isError) claim.reset();
        }}
        isInvalid={claim.isError || (typed.trim() !== "" && !code)}
        errorMessage={claim.isError ? t(claimErrorKey(claim.error)) : t("referral.codeInvalid")}
      />
      <div>
        <Button type="submit" variant="secondary" isDisabled={!code || claim.isPending}>
          {t("referral.apply")}
        </Button>
      </div>
    </form>
  );
}

/** Today's referral status of one neighbour, in words that never name them. @param {{ item: import("./referrals.js").ReferralItem, lang: string }} props */
function ReferralRow({ item, lang }) {
  const { t } = useTranslation();
  const converted = item.status === "converted";
  return (
    <li className="flex items-center justify-between gap-3 border-b border-line py-3 last:border-b-0">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm leading-5">
          {converted && item.converted_on
            ? t("referral.row.converted", { date: shortDate(item.converted_on, lang) })
            : t(`referral.row.${item.status}`, { date: shortDate(item.joined_on, lang) })}
        </span>
        {converted && (
          <span className="text-xs leading-[18px] text-fg-secondary">
            {item.points
              ? t("referral.row.points", { points: item.points })
              : t("referral.row.capped")}
          </span>
        )}
      </div>
      <StatusPill
        status={converted ? "delivered" : item.status === "joined" ? "preparing" : "planned"}
      >
        {t(`referral.status.${item.status}`)}
      </StatusPill>
    </li>
  );
}

/**
 * Invite neighbours (M9 §3.3, US-3): my code with Share and Copy, what a joined neighbour earns, who
 * has joined and where each one stands (no names), and, if nobody referred me, a field for a
 * neighbour's code. Quiet when the referrals cannot be loaded: this is a bonus on the Society screen.
 * @param {{ lang: string, onInvite: () => void }} props
 */
export function ReferralsSection({ lang, onInvite }) {
  const { t } = useTranslation();
  const { data: r } = useReferrals();
  if (!r) return null;

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(r.code);
      toast(t("referral.codeCopied"));
    } catch {
      toast(t("society.share.copyFailed"));
    }
  };
  const by = r.referred_by;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="referral-title">
      <h2 id="referral-title" className="text-lg leading-[26px] font-bold">
        {t("referral.title")}
      </h2>
      <div className="flex flex-col gap-3 rounded-md bg-surface p-4">
        <p className="text-sm leading-[22px] text-fg-secondary">
          {t("referral.lead", {
            referrer: r.rewards.referrer_points,
            referee: r.rewards.referee_points,
          })}
        </p>
        <div className="flex items-center justify-between gap-2 rounded-sm border border-line-strong bg-bg py-1 pr-1 pl-3">
          <div className="flex flex-col">
            <span className="text-xs leading-[18px] text-fg-secondary">
              {t("referral.yourCode")}
            </span>
            <strong className="font-mono text-xl leading-7 tracking-[0.12em]">{r.code}</strong>
          </div>
          <Button variant="quiet" onPress={copyCode}>
            <CopyIcon aria-hidden size={18} />
            {t("referral.copyCode")}
          </Button>
        </div>
        <Button variant="secondary" block onPress={onInvite}>
          {t("onboarding.unlock.invite")}
        </Button>
        <p className="text-xs leading-[18px] text-fg-secondary">
          {t("referral.cap", { n: r.rewards.monthly_cap })}
        </p>
      </div>
      <dl className="grid grid-cols-3 gap-2 text-center">
        {[
          [r.summary.joined, t("referral.stat.joined")],
          [r.summary.converted, t("referral.stat.converted")],
          [r.summary.points_earned, t("referral.stat.points")],
        ].map(([n, label]) => (
          <div key={label} className="flex flex-col rounded-md bg-surface px-2 py-3">
            <dd className="text-xl leading-7 font-bold tabular-nums">{n}</dd>
            <dt className="text-xs leading-[18px] text-fg-secondary">{label}</dt>
          </div>
        ))}
      </dl>
      {r.items.length === 0 ? (
        <p className="text-sm leading-[22px] text-fg-secondary">{t("referral.empty")}</p>
      ) : (
        <ul>
          {r.items.map((item) => (
            <ReferralRow key={item.id} item={item} lang={lang} />
          ))}
        </ul>
      )}
      {by ? (
        <p className="rounded-md bg-surface p-4 text-sm leading-[22px]">
          {by.status === "converted"
            ? t("referral.by.converted", { points: by.points ?? r.rewards.referee_points })
            : t(`referral.by.${by.status}`, { points: r.rewards.referee_points })}
        </p>
      ) : (
        <ReferralClaim points={r.rewards.referee_points} />
      )}
    </section>
  );
}
