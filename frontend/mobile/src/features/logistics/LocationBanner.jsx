import { Button } from "@gharbasket/ui";
import { MapPinLineIcon } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { openLocationSettings } from "@/shared/native/backgroundLocation.js";
import { showDisclosure, useLocationStatus } from "./location.js";

/**
 * On the rider's route while it is in progress: location is off for GharBasket. After Not now on
 * the disclosure it offers Share location (the disclosure again); after Android refused, Open
 * settings (Android will not ask again).
 */
export function LocationBanner() {
  const { t } = useTranslation();
  const phase = useLocationStatus((s) => s.phase);
  if (phase !== "denied" && phase !== "declined") return null;
  const declined = phase === "declined";
  return (
    <div
      role="alert"
      className="flex w-full items-center gap-2 rounded-sm bg-danger-soft px-3 py-2 text-sm leading-5 font-medium text-fg"
    >
      <MapPinLineIcon aria-hidden size={20} className="shrink-0 text-danger" />
      <span className="flex-1">
        {t(declined ? "rider.location.declined" : "rider.location.denied")}
      </span>
      <Button
        variant="quiet"
        onPress={declined ? showDisclosure : openLocationSettings}
        className="min-h-10 px-2 text-link underline"
      >
        {t(declined ? "rider.location.share" : "rider.location.openSettings")}
      </Button>
    </div>
  );
}
