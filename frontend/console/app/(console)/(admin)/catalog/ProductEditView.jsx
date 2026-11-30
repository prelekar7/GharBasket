"use client";

import {
  Button,
  Chip,
  MoneyText,
  ParchiList,
  SegmentedControl,
  Select,
  Switch,
  TextField,
  toast,
} from "@gharbasket/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { CheckIcon } from "@/components/icons.jsx";
import { LinkButton } from "@/components/LinkButton.jsx";
import {
  formatDay,
  kindLabel,
  NEW_PRODUCT_KINDS,
  shortName,
  stepLabel,
  TAGS,
  UNITS,
} from "@/lib/catalog.js";
import { createProduct, editProduct } from "./actions.js";
import { HistorySheet } from "./HistorySheet.jsx";
import { changesOf, check, createBody, slugOf, toForm } from "./product-form.js";

/** @typedef {import("@/lib/catalog.js").ProductRecord} ProductRecord */
/** @typedef {import("./product-form.js").Form} Form */

/** @param {string} s */
const whole = (s) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : Number.NaN);

/**
 * Edit one product (M2, admin), or add a new one when `product` is null. A change sends only the fields that changed,
 * with the version it read as `If-Match`, and offers Undo; a new product sends an Idempotency-Key made for this
 * save. What you typed stays if the save fails. Slug, kind and step never change once a product exists.
 * @param {{ product: ProductRecord | null, price: import("@/lib/catalog.js").HubPrice | null,
 *   categories: { id: string, name: string }[], hubName: string }} props
 */
export function ProductEditView({ product, price, categories, hubName }) {
  const router = useRouter();
  const [saved, setSaved] = useState(product);
  const [form, setForm] = useState(() => toForm(product));
  /** While true, the slug follows the English name; typing in the slug field stops that. */
  const [slugFollows, setSlugFollows] = useState(product === null);
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [formError, setFormError] = useState("");
  const [saving, startSaving] = useTransition();
  /** One Idempotency-Key per new product: made on the first press, dropped when the values change. */
  const key = useRef(/** @type {string | null} */ (null));

  const isNew = product === null;
  const dirty = saved !== null && Object.keys(changesOf(saved, form)).length > 0;
  const tagOptions = [...new Set([...TAGS, ...form.tags])];

  /**
   * @template {keyof Form} K
   * @param {K} field @param {Form[K]} value
   */
  function set(field, value) {
    key.current = null;
    setForm((f) => ({
      ...f,
      [field]: value,
      ...(field === "en" && slugFollows ? { slug: slugOf(/** @type {string} */ (value)) } : {}),
    }));
  }

  /** @param {string} field */
  const error = (field) => errors[field];

  /** @param {import("./actions.js").SaveResult} result @returns {result is { ok: true, product: ProductRecord }} */
  function settled(result) {
    if (result.ok) {
      setFormError("");
      setErrors({});
      return true;
    }
    setErrors(result.fields);
    setFormError(result.message);
    return false;
  }

  const offline = () => ({
    ok: /** @type {const} */ (false),
    message: "That did not go through. Check your connection and try again.",
    fields: {},
  });

  function add() {
    key.current ??= crypto.randomUUID();
    const idempotencyKey = key.current;
    startSaving(async () => {
      const result = await createProduct(createBody(form), idempotencyKey).catch(offline);
      if (!settled(result)) return;
      key.current = null;
      toast(`${result.product.names.en} added`);
      router.replace(`/catalog/${result.product.id}`);
    });
  }

  /** @param {ProductRecord} before */
  function edit(before) {
    startSaving(async () => {
      const patch = changesOf(before, form);
      const result = await editProduct(before.id, before.version, patch).catch(offline);
      if (!settled(result)) return;
      setSaved(result.product);
      setForm(toForm(result.product));
      toast(`${result.product.names.en} saved`, {
        action: { label: "Undo", onClick: () => undo(before, result.product) },
      });
      router.refresh();
    });
  }

  /** Puts back what the save changed (a new PATCH, at the saved version). @param {ProductRecord} before @param {ProductRecord} after */
  function undo(before, after) {
    startSaving(async () => {
      const patch = changesOf(after, toForm(before));
      const result = await editProduct(after.id, after.version, patch);
      if (result.ok) {
        setSaved(result.product);
        setForm(toForm(result.product));
        toast("Change undone");
        router.refresh();
      } else {
        toast(result.message);
      }
    });
  }

  function onSave() {
    const found = check(form, isNew);
    setErrors(found);
    if (Object.keys(found).length) {
      setFormError("Check the highlighted fields and try again.");
      return;
    }
    setFormError("");
    if (saved) edit(saved);
    else add();
  }

  const title = isNew ? "Add product" : saved?.names.en || "Product";
  const categoryName = categories.find((c) => c.id === form.category)?.name;
  const step = saved ? saved.step : { qty: whole(form.qty), unit: form.unit };
  const stepText = Number.isFinite(step.qty) ? stepLabel(step) : "—";

  return (
    <>
      <nav aria-label="Breadcrumb" className="text-sm leading-5 text-fg-secondary">
        <Link href="/catalog" className="rounded-xs text-link underline focus-visible:shadow-focus">
          Catalog
        </Link>{" "}
        › {title}
      </nav>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="font-display text-[28px] leading-[34px] font-semibold">{title}</h1>
          <p className="text-sm leading-5 text-fg-secondary">
            {isNew
              ? "Every product needs its English, Hindi and Marathi name before it can go in a price list."
              : `${[categoryName, saved?.slug].filter(Boolean).join(" · ")} · every change is saved to the audit log`}
          </p>
        </div>
        <div className="flex gap-2">
          {saved && <HistorySheet productId={saved.id} productName={saved.names.en} />}
          <LinkButton href="/catalog" variant="quiet">
            Cancel
          </LinkButton>
          <Button variant="primary" onPress={onSave} isDisabled={saving || (!isNew && !dirty)}>
            <CheckIcon />
            {isNew ? "Add product" : "Save product"}
          </Button>
        </div>
      </div>

      {formError && (
        <p
          role="alert"
          className="rounded-md border border-danger bg-danger-soft px-3.5 py-3 text-[15px] leading-[22px]"
        >
          {formError}
        </p>
      )}

      <div className="flex flex-wrap items-start gap-4">
        <div className="flex min-w-0 flex-[2_1_480px] flex-col gap-4">
          <Card title="Names">
            <p className="text-sm leading-5 text-fg-secondary">
              The app shows the name in the person’s language. Search matches all three, plus the
              spellings below.
            </p>
            <div className="grid gap-3 min-[600px]:grid-cols-3">
              {
                /** @type {const} */ ([
                  ["en", "English"],
                  ["hi", "Hindi"],
                  ["mr", "Marathi"],
                ]).map(([lang, label]) => (
                  <TextField
                    key={lang}
                    label={label}
                    value={form[lang]}
                    onChange={(v) => set(lang, v)}
                    isInvalid={!!error(lang)}
                    errorMessage={error(lang)}
                  />
                ))
              }
            </div>
            <TextField
              label="Other spellings people type"
              description="Comma-separated, in English letters (Hinglish too). Hindi and Marathi spellings already saved stay as they are."
              value={form.synonyms}
              onChange={(v) => set("synonyms", v)}
              isInvalid={!!error("synonyms")}
              errorMessage={error("synonyms")}
              className="max-w-none!"
            />
            {isNew && (
              <TextField
                label="Slug"
                description="Its name in links and exports. Lowercase words joined by hyphens; it never changes."
                value={form.slug}
                onChange={(v) => {
                  setSlugFollows(false);
                  set("slug", v);
                }}
                isInvalid={!!error("slug")}
                errorMessage={error("slug")}
                className="max-w-[360px]!"
              />
            )}
          </Card>

          <Card title="How it’s sold">
            <div className="grid items-start gap-3 min-[600px]:grid-cols-3">
              <Select
                label="Category"
                value={form.category}
                onChange={(v) => set("category", v)}
                placeholder="Pick a category"
                options={categories.map((c) => ({ value: c.id, label: c.name }))}
                error={error("category_id")}
              />
              {isNew && (
                <>
                  <TextField
                    label="Step size"
                    inputMode="numeric"
                    description="One tap on + adds this much"
                    value={form.qty}
                    onChange={(v) => set("qty", v)}
                    isInvalid={!!error("qty")}
                    errorMessage={error("qty")}
                  />
                  <Select
                    label="Unit"
                    value={form.unit}
                    onChange={(v) => set("unit", v)}
                    options={UNITS}
                  />
                </>
              )}
            </div>
            {isNew ? (
              <SegmentedControl
                label="Kind"
                value={form.kind}
                onChange={(v) => set("kind", v)}
                options={NEW_PRODUCT_KINDS}
              />
            ) : (
              <p className="text-sm leading-5 text-fg-secondary">
                Sold in steps of {stepText} · {kindLabel(form.kind)}. Step and kind never change: to
                sell it another way, add a new product and switch this one off.
              </p>
            )}
            <TextField
              label="Shelf life (hours)"
              inputMode="numeric"
              description="Used by packing and waste planning"
              value={form.shelf}
              onChange={(v) => set("shelf", v)}
              isInvalid={!!error("shelf_life_h")}
              errorMessage={error("shelf_life_h")}
              className="max-w-[240px]!"
            />
          </Card>

          <Card title="Tags">
            <p className="text-sm leading-5 text-fg-secondary">
              Codes the planner uses for food rules and health needs. Shown to customers as reason
              chips, never as codes.
            </p>
            <div className="flex flex-wrap gap-2">
              {tagOptions.map((tag) => (
                <Chip
                  key={tag}
                  isSelected={form.tags.includes(tag)}
                  onChange={(on) =>
                    set("tags", on ? [...form.tags, tag] : form.tags.filter((t) => t !== tag))
                  }
                >
                  {tag}
                </Chip>
              ))}
            </div>
          </Card>
        </div>

        <aside className="flex min-w-0 flex-[1_1_300px] flex-col gap-4">
          <Card title={`Price at ${hubName}`}>
            {price ? (
              <>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm leading-5 text-fg-secondary">
                    Per {stepText}, from {formatDay(price.valid_from)}
                  </span>
                  <MoneyText paise={price.price_paise} size="lg" />
                </div>
                <Link
                  href="/prices"
                  className="w-fit rounded-xs text-link underline focus-visible:shadow-focus"
                >
                  Change in Prices
                </Link>
              </>
            ) : (
              <p className="text-sm leading-5 text-fg-secondary">
                No price yet. It gets one when a price list that includes this product is published.
              </p>
            )}
          </Card>
          {price && (
            <Card title="In the app">
              <ParchiList
                items={[
                  {
                    name: shortName(form.en.trim() || "Product"),
                    qty: stepText,
                    pricePaise: price.price_paise,
                  },
                ]}
              />
            </Card>
          )}
          {!isNew && (
            <Card>
              <Switch
                label="Active"
                description="Inactive products leave search, boxes and price lists from the next week"
                isSelected={form.active}
                onChange={(v) => set("active", v)}
              />
            </Card>
          )}
        </aside>
      </div>
    </>
  );
}

/** @param {{ title?: string, children: import("react").ReactNode }} props */
function Card({ title, children }) {
  return (
    <section className="flex flex-col gap-3.5 rounded-md border border-line bg-bg p-5">
      {title && <h2 className="text-[17px] leading-6 font-bold">{title}</h2>}
      {children}
    </section>
  );
}
