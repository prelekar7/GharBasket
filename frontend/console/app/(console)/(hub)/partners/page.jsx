import { getPartnerLists } from "./data.js";
import { PartnersView } from "./PartnersView.jsx";
import { RateCard } from "./RateCard.jsx";

export const metadata = { title: "Partners and KYC" };

export default async function Page() {
  const { applications, partners, now, rates, hubId, today, canEditRates } =
    await getPartnerLists();
  return (
    <>
      <PartnersView applications={applications} partners={partners} now={now} />
      <RateCard rates={rates} hubId={hubId} today={today} canEdit={canEditRates} />
    </>
  );
}
