"use client";

import { PageError } from "../_fleet/PageError.jsx";

/** @param {{ reset: () => void }} props */
export default function PickupsError({ reset }) {
  return <PageError what="pickups" reset={reset} />;
}
