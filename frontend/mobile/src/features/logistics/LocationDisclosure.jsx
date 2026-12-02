import { Button, Sheet } from "@gharbasket/ui";
import { ClockIcon, EyeIcon, MapPinLineIcon } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { openExternal } from "@/shared/native/links.js";
import { PRIVACY_URL } from "./disclosure.js";
import { continueDisclosure, declineDisclosure, useLocationStatus } from "./location.js";

/**
 * Google Play's prominent disclosure for the rider's background location, shown before Android's
 * location prompt (disclosure.js; handbook 12.10). Mounted once in the rider shell; it opens in the
 * `disclose` phase. Swiping it away is Not now.
 */
export function LocationDisclosure() {
  const { t } = useTranslation();
  const open = useLocationStatus((s) => s.phase === "disclose");
  const points = [
    { Icon: ClockIcon, text: t("rider.location.disclosure.when") },
    { Icon: EyeIcon, text: t("rider.location.disclosure.who") },
  ];
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) declineDisclosure();
      }}
      title={t("rider.location.disclosure.title")}
      footer={
        <>
          <Button size="lg" onPress={declineDisclosure}>
            {t("rider.location.disclosure.notNow")}
          </Button>
          <Button variant="primary" size="lg" onPress={continueDisclosure}>
            {t("rider.location.disclosure.continue")}
          </Button>
        </>
      }
    >
      <div className="flex gap-3">
        <MapPinLineIcon aria-hidden size={24} className="shrink-0 text-primary" />
        <p className="m-0 text-base leading-6 font-semibold">
          {t("rider.location.disclosure.lead")}
        </p>
      </div>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {points.map(({ Icon, text }) => (
          <li key={text} className="flex gap-3 text-[15px] leading-[22px] text-fg-secondary">
            <Icon aria-hidden size={20} className="mt-0.5 shrink-0" />
            <span>{text}</span>
          </li>
        ))}
      </ul>
      <p className="m-0 text-[15px] leading-[22px] text-fg-secondary">
        {t("rider.location.disclosure.more")}{" "}
        <a
          href={PRIVACY_URL}
          onClick={(e) => {
            e.preventDefault();
            openExternal(PRIVACY_URL);
          }}
          className="font-semibold text-link underline"
        >
          {t("rider.location.disclosure.privacy")}
        </a>
      </p>
    </Sheet>
  );
}
