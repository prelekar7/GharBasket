import { Badge, Button, formatPaise } from "@gharbasket/ui";
import { useTranslation } from "react-i18next";
import { canEdit, canWithdraw, STATUS_TONE } from "./menus.js";

/** @typedef {import("./menus.js").KitchenMenu} KitchenMenu */

/**
 * One date and meal: her menu with its status (and the reviewer's note on a send-back), or an Add
 * button while the slot is open.
 * @param {{ slot: import("./menus.js").MenuSlot, onAdd: () => void, onEdit: () => void, onWithdraw: (m: KitchenMenu) => void }} props
 */
export function MenuSlotRow({ slot, onAdd, onEdit, onWithdraw }) {
  const { t } = useTranslation();
  const meal = t("kitchen.meal", { meal: slot.meal });
  const menu = slot.menu;
  return (
    <li className="flex flex-col gap-1 border-b border-line py-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex flex-col">
          <strong className="font-semibold">{meal}</strong>
          <span className="text-[15px] leading-[22px] text-fg-secondary">
            {menu
              ? `${menu.product.name} · ${formatPaise(menu.price_paise)}`
              : slot.open
                ? t("kitchen.menus.none")
                : t("kitchen.menus.closed")}
          </span>
        </span>
        {menu ? (
          <Badge tone={STATUS_TONE[menu.status]}>{t(`kitchen.menus.status.${menu.status}`)}</Badge>
        ) : (
          slot.open && <Button onPress={onAdd}>{t("kitchen.menus.add")}</Button>
        )}
      </div>
      {menu?.status === "sent_back" && menu.note && (
        <p className="text-[15px] leading-[22px] text-danger">
          {t("kitchen.menus.note", { note: menu.note })}
        </p>
      )}
      {menu && (canEdit(menu) || canWithdraw(menu)) && (
        <div className="flex gap-2">
          {canEdit(menu) && (
            <Button onPress={onEdit}>
              {menu.status === "withdrawn"
                ? t("kitchen.menus.offerAgain")
                : t("kitchen.menus.edit")}
            </Button>
          )}
          {canWithdraw(menu) && (
            <Button variant="quiet" onPress={() => onWithdraw(menu)}>
              {t("kitchen.menus.withdraw")}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
