import { LegalDocument } from "@/components/public/LegalDocument.jsx";

export const metadata = {
  title: { absolute: "Delete Your Account · GharBasket" },
  description:
    "How to delete your GharBasket account, in the app or by email, and which data is deleted or kept.",
  alternates: { canonical: "/delete-account" },
  robots: { index: true, follow: true },
};

/**
 * The account deletion page Google Play asks for (a web link where people can request deletion
 * without the app). Rendered from docs/legal/delete-account.md (copied to content/legal/) at build time.
 */
export default function DeleteAccountPage() {
  return <LegalDocument doc="delete-account" />;
}
