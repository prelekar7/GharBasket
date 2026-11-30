import { Button, Sheet, toast } from "@gharbasket/ui";
import { CopyIcon, WhatsappLogoIcon } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { inviteLink, whatsappShare } from "./invite.js";
import { useReferrals } from "./referrals.js";

/**
 * Invite neighbours: the message they'll get, then WhatsApp or Copy link (design Core-S3). The link
 * (`/s/<slug>?ref=<my code>`) carries my referral code from GET /v1/referrals, so a neighbour who
 * joins from it is credited and I am too (M9 §3.3), and a line under the preview says what both
 * earn. Until the code is known the link has no code (still a working invite).
 * `message` replaces the invite text, e.g. with this month's impact (HcImpact); the link stays.
 * @param {{ open: boolean, onClose: () => void, society: Pick<import("./queries.js").Society, "id" | "slug" | "name" | "captain">, unlock?: import("./queries.js").Unlock | null, message?: (link: string) => string }} props
 */
export function ShareSheet({ open, onClose, society: s, unlock, message: custom }) {
  const { t } = useTranslation();
  const referrals = useReferrals().data;
  const link = inviteLink(s.slug, referrals?.code);
  const message = custom
    ? custom(link)
    : s.captain
      ? t("society.share.message", { captain: s.captain.display_name, link })
      : unlock
        ? t("society.share.messageUnlocking", {
            n: Math.max(0, unlock.threshold - unlock.joined),
            society: s.name,
            link,
          })
        : t("society.share.messageGeneric", { society: s.name, link });

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("society.share.title", { society: s.name })}
      footer={
        <div className="flex flex-col gap-2">
          <Button
            variant="primary"
            size="lg"
            block
            onPress={() => {
              whatsappShare(message);
              onClose();
            }}
          >
            <WhatsappLogoIcon aria-hidden size={22} weight="fill" />
            {t("society.share.whatsapp")}
          </Button>
          <Button
            variant="secondary"
            size="lg"
            block
            onPress={async () => {
              try {
                await navigator.clipboard.writeText(message);
                toast(t("onboarding.done.copied"));
              } catch {
                toast(t("society.share.copyFailed"));
              }
            }}
          >
            <CopyIcon aria-hidden size={20} />
            {t("society.share.copy")}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <span className="text-xs leading-[18px] font-semibold tracking-[0.04em] text-fg-secondary uppercase">
          {t("society.share.preview")}
        </span>
        <p className="rounded-[16px_16px_16px_4px] bg-surface px-3.5 py-2.5 text-sm leading-5">
          {message}
        </p>
        {referrals && (
          <p className="text-xs leading-[18px] text-fg-secondary">
            {t("referral.shareReward", {
              referrer: referrals.rewards.referrer_points,
              referee: referrals.rewards.referee_points,
            })}
          </p>
        )}
      </div>
    </Sheet>
  );
}
