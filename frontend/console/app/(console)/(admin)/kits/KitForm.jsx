"use client";

import { Button, Select, toast } from "@gharbasket/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { CheckIcon } from "@/components/icons.jsx";
import { LinkButton } from "@/components/LinkButton.jsx";
import { checkKit, SERVINGS } from "@/lib/kits.js";
import { createKit, previewKit } from "./actions.js";
import { KitLines } from "./KitLines.jsx";

/**
 * Make a kit from a recipe (M2 §3.6): pick the recipe, how many people it serves and the category, look at
 * the lines it would make, then create it. The lines always come from the recipe; nothing is typed by hand.
 * @param {{ recipes: { id: string, names: { en: string } }[], categories: { id: string, name: string }[] }} props
 */
export function KitForm({ recipes, categories }) {
  const router = useRouter();
  const [form, setForm] = useState({ recipe_id: "", servings: "4", category_id: "" });
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [formError, setFormError] = useState("");
  const [existing, setExisting] = useState(/** @type {string | null} */ (null));
  const [preview, setPreview] = useState(
    /** @type {import("@/lib/kits.js").KitPreview | null} */ (null),
  );
  const [pending, startTransition] = useTransition();
  /** One Idempotency-Key per create intent: made on the first press, dropped when the values change. */
  const key = useRef(/** @type {string | null} */ (null));

  /** @param {"recipe_id" | "servings" | "category_id"} field @param {string} value */
  function set(field, value) {
    key.current = null;
    setExisting(null);
    setFormError("");
    const next = { ...form, [field]: value };
    setForm(next);
    if (field === "category_id") return;
    setPreview(null);
    if (!next.recipe_id) return;
    startTransition(async () => {
      const result = await previewKit(next.recipe_id, Number(next.servings)).catch(() => null);
      if (result?.ok) setPreview(result.preview);
      else setFormError(result?.message || "The preview did not load. Try again.");
    });
  }

  function onCreate() {
    const found = checkKit(form);
    setErrors(found);
    if (Object.keys(found).length) {
      setFormError("Check the highlighted fields and try again.");
      return;
    }
    setFormError("");
    key.current ??= crypto.randomUUID();
    const idempotencyKey = key.current;
    startTransition(async () => {
      const input = { ...form, servings: Number(form.servings) };
      const result = await createKit(input, idempotencyKey).catch(() => null);
      if (result?.ok) {
        key.current = null;
        toast(`${result.kit.names.en} made. It goes on sale once it is active and priced.`);
        router.replace(`/kits/${result.kit.product_id}`);
        return;
      }
      setExisting(result?.ok === false ? result.productId : null);
      setFormError(
        result?.message || "That did not go through. Check your connection and try again.",
      );
    });
  }

  return (
    <>
      <nav aria-label="Breadcrumb" className="text-sm leading-5 text-fg-secondary">
        <Link href="/kits" className="rounded-xs text-link underline focus-visible:shadow-focus">
          Kits
        </Link>{" "}
        › New kit
      </nav>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="font-display text-[28px] leading-[34px] font-semibold">
            New kit from a recipe
          </h1>
          <p className="text-sm leading-5 text-fg-secondary">
            The kit holds the recipe's vegetables, fruit and salad for the people it serves, cut at
            the hub. Staples and optional ingredients stay out.
          </p>
        </div>
        <div className="flex gap-2">
          <LinkButton href="/kits" variant="quiet">
            Cancel
          </LinkButton>
          <Button variant="primary" onPress={onCreate} isDisabled={pending || !preview}>
            <CheckIcon />
            Create kit
          </Button>
        </div>
      </div>

      {formError && (
        <p
          role="alert"
          className="rounded-md border border-danger bg-danger-soft px-3.5 py-3 text-[15px] leading-[22px]"
        >
          {formError}
          {existing && (
            <>
              {" "}
              <Link href={`/kits/${existing}`} className="font-semibold text-link underline">
                Open that kit
              </Link>
            </>
          )}
        </p>
      )}

      <section className="flex flex-col gap-3.5 rounded-md border border-line bg-bg p-5">
        <h2 className="text-[17px] leading-6 font-bold">Recipe and servings</h2>
        <div className="grid items-start gap-3 min-[600px]:grid-cols-3">
          <Select
            label="Recipe"
            placeholder="Pick a recipe"
            value={form.recipe_id}
            onChange={(v) => set("recipe_id", v)}
            options={recipes.map((r) => ({ value: r.id, label: r.names.en }))}
            error={errors.recipe_id}
          />
          <Select
            label="Serves"
            value={form.servings}
            onChange={(v) => set("servings", v)}
            options={SERVINGS}
            error={errors.servings}
          />
          <Select
            label="Category"
            placeholder="Pick a category"
            value={form.category_id}
            onChange={(v) => set("category_id", v)}
            options={categories.map((c) => ({ value: c.id, label: c.name }))}
            error={errors.category_id}
          />
        </div>
      </section>

      <section
        aria-busy={pending}
        className="flex flex-col gap-3.5 rounded-md border border-line bg-bg p-5"
      >
        <h2 className="text-[17px] leading-6 font-bold">What goes in</h2>
        {preview ? (
          <>
            <p className="text-sm leading-5 text-fg-secondary">
              {preview.names.en} · {preview.names.hi} · {preview.names.mr} ({preview.slug})
            </p>
            <KitLines lines={preview.lines} />
          </>
        ) : (
          <p className="text-sm leading-5 text-fg-secondary">
            {pending ? "Working out the lines…" : "Pick a recipe to see the lines."}
          </p>
        )}
      </section>
    </>
  );
}
