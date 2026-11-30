"use client";

import { PageError } from "@/components/catalog/PageError.jsx";

/** @param {{ reset: () => void }} props */
export default function KitsError({ reset }) {
  return <PageError reset={reset} what="the kits" />;
}
