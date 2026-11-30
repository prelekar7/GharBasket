import {
  Button,
  Checkbox,
  formatPaise,
  QtyStepper,
  RadioCards,
  Sheet,
  TextField,
  toast,
} from "@gharbasket/ui";
import { CameraIcon, PlusIcon, XIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/lib/api.js";
import { NATIVE } from "@/lib/env.js";
import { UploadTooLargeError, uploadOnce } from "@/lib/upload.js";
import { photoFile, takePhoto } from "@/shared/native/camera.js";
import { useOrder, useReportIssue } from "./queries.js";

/** Problems with items: they need the items (M4 §3.2) and only once the box is delivered. */
const LINE_KINDS = ["missing", "damaged", "quality", "wrong_item"];
/** At most 3 photos per problem (M4 IssueIn `photo_keys`). */
export const MAX_PHOTOS = 3;

/**
 * Which problems fit the order now: item problems once it is delivered (and only if it has
 * lines; a tiffin has none), "hasn't come" while it is on the way, "something else" always.
 * @param {import("./queries.js").Order | undefined} order
 * @returns {string[]}
 */
export function issueKinds(order) {
  const delivered = order?.status === "delivered";
  const lines = (order?.lines?.length ?? 0) > 0;
  return [...(delivered && lines ? LINE_KINDS : []), ...(delivered ? [] : ["late"]), "other"];
}

/**
 * What can still be claimed of each line: delivered (qty minus the hub's shortage). Earlier
 * reports on the same order count too, but only the API knows them (422 with `max_qty`).
 * @param {import("./queries.js").OrderLine} line
 */
const room = (line) => Math.max(0, line.qty - line.shortage_qty);

/**
 * "Report a problem" with a delivery (POST /v1/orders/{id}/issues, M4 §3.2). Item problems name
 * the items and how many; a note and up to 3 photos help the hub (a damaged item with no photo is
 * never credited automatically, it waits for the hub). Photos go straight to private storage
 * first (lib/upload.js); the problem carries only their keys.
 * @param {{ orderId: string | undefined, open: boolean, onOpenChange: (open: boolean) => void }} props
 */
export function ProblemSheet({ orderId, open, onOpenChange }) {
  const { t, i18n } = useTranslation();
  const order = useOrder(open ? orderId : undefined, i18n.resolvedLanguage ?? "en-IN").data;
  const kinds = issueKinds(order);
  const [picked, setPicked] = useState(/** @type {string | null} */ (null));
  const kind = picked && kinds.includes(picked) ? picked : kinds[0];
  const [qty, setQty] = useState(/** @type {Record<string, number>} */ ({}));
  const [note, setNote] = useState("");
  const [photos, setPhotos] = useState(/** @type {File[]} */ ([]));
  const [sending, setSending] = useState(false);
  const uploads = useRef(new WeakMap());
  const fileInput = useRef(/** @type {HTMLInputElement | null} */ (null));
  const report = useReportIssue(orderId);

  const needsItems = LINE_KINDS.includes(kind);
  const lines = (order?.lines ?? []).filter((l) => room(l) > 0);
  const items = Object.entries(qty)
    .filter(([, n]) => n > 0)
    .map(([product_id, n]) => ({ product_id, qty: n }));
  const ready = !!order && (!needsItems || items.length > 0);

  const reset = () => {
    setPicked(null);
    setQty({});
    setNote("");
    setPhotos([]);
    uploads.current = new WeakMap();
  };
  const close = (/** @type {boolean} */ next) => {
    if (!next) reset();
    onOpenChange(next);
  };

  /** The Android app's camera or gallery; the web keeps the file input. @param {"camera" | "gallery"} source */
  const addPhoto = async (source) => {
    const photo = await takePhoto({ source }).catch(() => {
      toast(t("photo.failed"));
      return null;
    });
    if (photo) setPhotos((p) => [...p, photoFile(photo)].slice(0, MAX_PHOTOS));
  };

  const send = async () => {
    setSending(true);
    try {
      const photo_keys = await Promise.all(
        photos.map((f) => uploadOnce(uploads.current, f, "order_issue_photo")),
      );
      const issue = await report.mutateAsync({
        kind,
        ...(needsItems ? { items } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(photo_keys.length ? { photo_keys } : {}),
      });
      close(false);
      toast(
        issue.status === "credited"
          ? t("orders.problemCredited", { amount: formatPaise(issue.credit_paise) })
          : t("orders.problemSent"),
      );
    } catch (e) {
      toast(failure(e, t));
    } finally {
      setSending(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={close}
      title={t("orders.problem")}
      description={t("orders.problemLead")}
      footer={
        <Button
          variant="primary"
          size="lg"
          block
          isDisabled={!ready}
          isPending={sending}
          onPress={send}
        >
          {t("orders.problemSend")}
        </Button>
      }
    >
      <div className="flex flex-col gap-5">
        <RadioCards
          label={t("orders.problem")}
          value={kind}
          onChange={setPicked}
          options={kinds.map((value) => ({ value, title: t(`orders.issues.${value}`) }))}
        />

        {needsItems && (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 font-semibold">{t("orders.problemItems")}</legend>
            {lines.map((line) => {
              const n = qty[line.product_id] ?? 0;
              return (
                <div key={line.product_id} className="flex flex-wrap items-center gap-3">
                  <Checkbox
                    isSelected={n > 0}
                    onChange={(on) => setQty((q) => ({ ...q, [line.product_id]: on ? 1 : 0 }))}
                    label={line.name}
                    description={line.step.label}
                  />
                  {n > 0 && room(line) > 1 && (
                    <QtyStepper
                      label={line.name}
                      value={n}
                      min={1}
                      max={room(line)}
                      onChange={(v) => setQty((q) => ({ ...q, [line.product_id]: v }))}
                      labels={{ decrease: t("orders.fewer"), increase: t("orders.more") }}
                    />
                  )}
                </div>
              );
            })}
          </fieldset>
        )}

        <TextField
          label={t("orders.problemNote")}
          value={note}
          onChange={setNote}
          maxLength={500}
        />

        {kind !== "late" && (
          <div className="flex flex-col gap-2">
            <span className="font-semibold">{t("orders.problemPhotos")}</span>
            <span className="text-sm text-fg-secondary">
              {t(
                kind === "damaged" || kind === "quality"
                  ? "orders.problemPhotosNeeded"
                  : "orders.problemPhotosLead",
              )}
            </span>
            <input
              ref={fileInput}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              hidden
              onChange={(e) =>
                setPhotos((p) => [...p, ...(e.target.files ?? [])].slice(0, MAX_PHOTOS))
              }
            />
            <div className="flex flex-wrap items-center gap-3">
              {NATIVE ? (
                <>
                  <Button
                    variant="secondary"
                    isDisabled={photos.length >= MAX_PHOTOS}
                    onPress={() => addPhoto("camera")}
                  >
                    <CameraIcon aria-hidden size={20} />
                    {t("photo.take")}
                  </Button>
                  <Button
                    variant="secondary"
                    isDisabled={photos.length >= MAX_PHOTOS}
                    onPress={() => addPhoto("gallery")}
                  >
                    <PlusIcon aria-hidden size={20} weight="bold" />
                    {t("photo.gallery")}
                  </Button>
                </>
              ) : (
                <Button
                  variant="secondary"
                  isDisabled={photos.length >= MAX_PHOTOS}
                  onPress={() => fileInput.current?.click()}
                >
                  <PlusIcon aria-hidden size={20} weight="bold" />
                  {t("orders.problemAddPhoto")}
                </Button>
              )}
              {photos.length > 0 && (
                <span className="flex items-center gap-2 text-sm text-fg-secondary">
                  {t("orders.problemPhotosAdded", { count: photos.length })}
                  <Button variant="quiet" onPress={() => setPhotos([])}>
                    <XIcon aria-hidden size={16} />
                    {t("orders.problemPhotosClear")}
                  </Button>
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}

/**
 * The toast for a problem that could not be sent.
 * @param {unknown} e @param {import("i18next").TFunction} t
 */
function failure(e, t) {
  if (e instanceof UploadTooLargeError) return t("photo.tooLarge", { mb: e.limitMb });
  if (e instanceof ApiError) {
    switch (e.code) {
      case "orders.issue_window_closed":
        return t("orders.problemWindowClosed");
      case "orders.too_many_issues":
        return t("orders.problemTooMany");
      case "orders.issue_qty_invalid":
        return t("orders.problemQtyInvalid", { max: Number(e.extra?.max_qty ?? 0) });
      case "platform.storage_unavailable":
        return t("orders.problemPhotosDown");
    }
  }
  return t("orders.problemFailed");
}
