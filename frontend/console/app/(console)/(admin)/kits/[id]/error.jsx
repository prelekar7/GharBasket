"use client";

import { PageError } from "@/components/catalog/PageError.jsx";

/** @param {{ reset: () => void }} props */
export default function KitError({ reset }) {
  return <PageError reset={reset} what="this kit" />;
}
