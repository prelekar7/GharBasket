import { Button, Checkbox, Sheet, Skeleton, TextField, toast } from "@gharbasket/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FieldHeader } from "@/components/FieldFrame.jsx";
import { dayLabel } from "@/features/kitchen/format.js";
import { KitchenError } from "@/features/kitchen/KitchenError.jsx";
import { MenuSlotRow } from "@/features/kitchen/MenuSlotRow.jsx";
import {
  dishesFor,
  formOf,
  formProblems,
  MAX_DISHES,
  menuBody,
  menuErrorKey,
  menuWeek,
} from "@/features/kitchen/menus.js";
import { useMyMenus, useRecipeChoices } from "@/features/kitchen/queries.js";
import { Muted } from "@/features/kitchen/ui.jsx";
import { request } from "@/lib/api.js";

/** My menus: what she offers for each date and meal, and where its review stands (M2 §3.5). */
// @ts-expect-error route paths are untyped in JavaScript (router plugin disableTypes)
export const Route = createFileRoute("/_auth/kitchen/menus")({ component: KitchenMenus });

/** @typedef {import("@/features/kitchen/menus.js").KitchenMenu} KitchenMenu */
/** @typedef {import("@/features/kitchen/menus.js").MenuSlot} MenuSlot */

const MENUS = "/v1/kitchens/me/tiffin-menus";

function KitchenMenus() {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage ?? "en-IN";
  const navigate = useNavigate();
  const menus = useMyMenus();
  const recipes = useRecipeChoices();
  const client = useQueryClient();
  const [editing, setEditing] = useState(/** @type {MenuSlot | null} */ (null));

  if (menus.isPending || recipes.isPending) return <Skeleton lines={10} />;
  if (menus.isError || recipes.isError) {
    return (
      <KitchenError
        errors={[menus.error, recipes.error]}
        onRetry={() => {
          menus.refetch();
          recipes.refetch();
        }}
      />
    );
  }

  /** Send a write; on any answer reload her menus, and say why when it was refused. */
  const send = async (/** @type {string} */ path, /** @type {object} */ init) => {
    try {
      await request(path, init);
      return true;
    } catch (e) {
      toast(t(`kitchen.menus.errors.${menuErrorKey(e)}`));
      return false;
    } finally {
      await client.invalidateQueries({ queryKey: ["kitchen", "menus"] });
    }
  };

  const withdraw = async (/** @type {KitchenMenu} */ menu) => {
    if (await send(`${MENUS}/${menu.id}/withdraw`, { method: "POST", body: {} }))
      toast(t("kitchen.menus.withdrawnToast"));
  };

  return (
    <>
      <FieldHeader
        title={t("kitchen.menus.title")}
        back={{ label: t("kitchen.menus.back"), onPress: () => navigate({ to: "/kitchen/menu" }) }}
      />
      <Muted>{t("kitchen.menus.help")}</Muted>
      {menuWeek(menus.data).map((day) => (
        <section key={day.date} className="flex flex-col">
          <h2 className="text-[19px] leading-[26px] font-bold">{dayLabel(day.date, lang)}</h2>
          <ul>
            {day.slots.map((slot) => (
              <MenuSlotRow
                key={slot.meal}
                slot={slot}
                onAdd={() => setEditing(slot)}
                onEdit={() => setEditing(slot)}
                onWithdraw={withdraw}
              />
            ))}
          </ul>
        </section>
      ))}
      {editing && (
        <MenuSheet
          slot={editing}
          recipes={recipes.data}
          onClose={() => setEditing(null)}
          onSave={async (form) => {
            const menu = editing.menu;
            const ok = menu
              ? await send(`${MENUS}/${menu.id}`, {
                  method: "PATCH",
                  body: menuBody(form, null),
                  headers: { "if-match": `"${menu.version}"` },
                })
              : await send(MENUS, { method: "POST", body: menuBody(form, editing) });
            if (ok) {
              setEditing(null);
              toast(t("kitchen.menus.sentToast"));
            }
          }}
        />
      )}
    </>
  );
}

/**
 * The form of a new menu or an edit: dishes served at that meal (up to six), the price per tiffin
 * and an optional name.
 * @param {{ slot: MenuSlot, recipes: import("@/features/kitchen/menus.js").RecipeChoice[], onClose: () => void, onSave: (form: import("@/features/kitchen/menus.js").MenuForm) => Promise<void> }} props
 */
function MenuSheet({ slot, recipes, onClose, onSave }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage ?? "en-IN";
  const [form, setForm] = useState(() => formOf(slot.menu));
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const problems = formProblems(form);
  const choices = dishesFor(recipes, slot.meal);

  const toggle = (/** @type {string} */ id, /** @type {boolean} */ on) =>
    setForm((f) => ({
      ...f,
      recipeIds: on ? [...f.recipeIds, id] : f.recipeIds.filter((r) => r !== id),
    }));

  return (
    <Sheet
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("kitchen.menus.form.title", {
        meal: t("kitchen.meal", { meal: slot.meal }),
        day: dayLabel(slot.date, lang),
      })}
      description={t("kitchen.menus.form.help")}
      footer={
        <>
          <Button variant="quiet" onPress={onClose}>
            {t("kitchen.menus.form.cancel")}
          </Button>
          <Button
            variant="primary"
            isDisabled={saving}
            onPress={async () => {
              setTried(true);
              if (problems.length) return;
              setSaving(true);
              await onSave(form);
              setSaving(false);
            }}
          >
            {t("kitchen.menus.form.submit")}
          </Button>
        </>
      }
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="pb-1 font-semibold">
          {t("kitchen.menus.form.dishes", { max: MAX_DISHES })}
        </legend>
        {choices.map((r) => (
          <Checkbox
            key={r.id}
            label={r.name}
            isSelected={form.recipeIds.includes(r.id)}
            onChange={(on) => toggle(r.id, on)}
          />
        ))}
      </fieldset>
      <TextField
        label={t("kitchen.menus.form.price")}
        description={t("kitchen.menus.form.priceHelp")}
        prefix="₹"
        inputMode="decimal"
        value={form.price}
        onChange={(price) => setForm((f) => ({ ...f, price }))}
      />
      <TextField
        label={t("kitchen.menus.form.name")}
        description={t("kitchen.menus.form.nameHelp")}
        maxLength={60}
        value={form.name}
        onChange={(name) => setForm((f) => ({ ...f, name }))}
      />
      {tried &&
        problems.map((p) => (
          <p key={p} role="alert" className="text-[15px] leading-[22px] text-danger">
            {t(`kitchen.menus.form.${p}`, { max: MAX_DISHES })}
          </p>
        ))}
    </Sheet>
  );
}
