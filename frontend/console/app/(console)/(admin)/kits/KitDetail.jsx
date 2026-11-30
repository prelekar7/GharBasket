"use client";

import { Badge, Button, Dialog, toast } from "@gharbasket/ui";
import Link from "next/link";
import { useState, useTransition } from "react";
import { formatShelfLife } from "@/lib/catalog.js";
import { formatWhen } from "@/lib/format.js";
import { regenerateKit, setKitActive } from "./actions.js";
import { KitLines } from "./KitLines.jsx";

/**
 * One kit (M2 §3.6): its recipe, servings and lines. When the recipe changed since the lines were made, an
 * admin can regenerate them; nothing changes by itself, because the lines are what a customer gets for the
 * kit's price. An admin also activates or deactivates the kit (the product PATCH); it is sold once it is
 * active and priced on a hub's price list.
 * @param {{ kit: import("@/lib/kits.js").AdminKit, canWrite: boolean }} props
 */
export function KitDetail({ kit: initial, canWrite }) {
  const [kit, setKit] = useState(initial);
  const [error, setError] = useState("");
  const [activating, setActivating] = useState(false);
  const [pending, startTransition] = useTransition();

  function onRegenerate() {
    setError("");
    startTransition(async () => {
      const result = await regenerateKit(kit.product_id).catch(() => null);
      if (result?.ok) {
        const changed = result.kit.version !== kit.version;
        setKit(result.kit);
        toast(
          changed ? "Lines remade from the recipe" : "Nothing changed: the lines already match",
        );
      } else {
        setError(
          result?.message || "That did not go through. Check your connection and try again.",
        );
      }
    });
  }

  /** @param {boolean} active */
  function onSetActive(active) {
    setError("");
    startTransition(async () => {
      const result = await setKitActive(kit.product_id, active, kit.version).catch(() => null);
      if (result?.ok) {
        setKit(result.kit);
        toast(
          active
            ? `${result.kit.names.en} is active. Price it on a hub's price list to sell it.`
            : `${result.kit.names.en} is switched off`,
        );
      } else {
        setError(
          result?.message || "That did not go through. Check your connection and try again.",
        );
      }
    });
  }

  return (
    <>
      <nav aria-label="Breadcrumb" className="text-sm leading-5 text-fg-secondary">
        <Link href="/kits" className="rounded-xs text-link underline focus-visible:shadow-focus">
          Kits
        </Link>{" "}
        › {kit.names.en}
      </nav>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="font-display text-[28px] leading-[34px] font-semibold">{kit.names.en}</h1>
          <p className="text-sm leading-5 text-fg-secondary">
            {kit.names.hi} · {kit.names.mr} · {kit.slug}
          </p>
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onPress={onRegenerate} isDisabled={pending}>
              Regenerate from the recipe
            </Button>
            <Button
              variant={kit.active ? "secondary" : "primary"}
              onPress={kit.active ? () => onSetActive(false) : () => setActivating(true)}
              isDisabled={pending}
            >
              {kit.active ? "Deactivate" : "Activate"}
            </Button>
          </div>
        )}
      </div>

      {kit.stale && (
        <p
          role="status"
          className="rounded-md border border-accent bg-accent-soft px-3.5 py-3 text-[15px] leading-[22px]"
        >
          The recipe changed since these lines were made.
          {canWrite
            ? " Regenerate to follow it, then check the kit's price."
            : " An admin can regenerate the kit."}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-md border border-danger bg-danger-soft px-3.5 py-3 text-[15px] leading-[22px]"
        >
          {error}
        </p>
      )}

      <section className="flex flex-col gap-3.5 rounded-md border border-line bg-bg p-5">
        <h2 className="text-[17px] leading-6 font-bold">Kit</h2>
        <dl className="grid gap-x-6 gap-y-2 text-[15px] leading-[22px] min-[600px]:grid-cols-[auto_1fr]">
          <dt className="text-fg-secondary">Recipe</dt>
          <dd>
            <Link href={`/recipes/${kit.recipe.id}`} className="text-link underline">
              {kit.recipe.name}
            </Link>
            {!kit.recipe.active && " (switched off)"}
          </dd>
          <dt className="text-fg-secondary">Serves</dt>
          <dd>{kit.servings}</dd>
          <dt className="text-fg-secondary">Shelf life</dt>
          <dd>{kit.shelf_life_h == null ? "—" : formatShelfLife(kit.shelf_life_h)}</dd>
          <dt className="text-fg-secondary">Status</dt>
          <dd>
            {kit.active ? (
              <Badge tone="primary">Active</Badge>
            ) : (
              <Badge tone="outline">Not active</Badge>
            )}
            <span className="ml-2 text-fg-secondary">
              {kit.active
                ? "On sale at every hub whose price list has it."
                : "Not on sale. It goes on sale once it is active and priced."}{" "}
              <Link href="/prices" className="text-link underline">
                Prices
              </Link>
            </span>
          </dd>
          <dt className="text-fg-secondary">Lines made</dt>
          <dd>
            {formatWhen(kit.generated_at)}
            {kit.generated_by?.name ? ` by ${kit.generated_by.name}` : ""}
          </dd>
        </dl>
      </section>

      <section className="flex flex-col gap-3.5 rounded-md border border-line bg-bg p-5">
        <h2 className="text-[17px] leading-6 font-bold">What goes in</h2>
        <KitLines lines={kit.lines} />
      </section>

      <Dialog
        title={`Activate ${kit.names.en}?`}
        confirmLabel="Activate"
        cancelLabel="Cancel"
        isOpen={activating}
        onOpenChange={setActivating}
        onConfirm={() => onSetActive(true)}
      >
        Customers can order it once a hub manager has priced it. Check the lines below, then add it
        to a hub's price list on the{" "}
        <Link href="/prices" className="text-link underline">
          Prices
        </Link>{" "}
        screen.
      </Dialog>
    </>
  );
}
