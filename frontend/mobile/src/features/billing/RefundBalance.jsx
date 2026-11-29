import { Button, Chip, Dialog, formatPaise, Sheet, TextField, toast } from "@gharbasket/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useRefunds, useRefundToSource } from "./queries.js";
import { MIN_REFUND_PAISE, refundAmountProblem, refundErrorKey, refundInFlight } from "./refund.js";

/**
 * "Refund my balance" on the Wallet screen (M5 §3.3, the Refund policy's "Wallet → Refund my
 * balance"): unused money back to the UPI or card it was paid with, all of it or a chosen amount,
 * after a clear confirm (Core-D3). The wallet is debited at once; `send_refunds` sends it to
 * Razorpay within minutes. While a refund is on its way the button gives way to its status, because
 * the API takes one at a time.
 * @param {{ balancePaise: number, refundablePaise: number }} props
 */
export function RefundBalance({ balancePaise, refundablePaise }) {
  const { t } = useTranslation();
  const refunds = useRefunds();
  const send = useRefundToSource();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [all, setAll] = useState(true);
  const [rupees, setRupees] = useState(0);
  const [error, setError] = useState(/** @type {string | null} */ (null));

  const inFlight = refundInFlight(refunds.data);
  if (inFlight) {
    return (
      <p className="text-sm leading-[22px] text-fg-secondary">
        {t("wallet.refund.onItsWay", { amount: formatPaise(inFlight.amount_paise) })}
      </p>
    );
  }
  if (refundablePaise < MIN_REFUND_PAISE) return null;

  const amountPaise = all ? refundablePaise : rupees * 100;
  const problem = all ? null : refundAmountProblem(amountPaise, refundablePaise);
  const amount = formatPaise(amountPaise);

  return (
    <section className="flex flex-col gap-2">
      {error && (
        <p role="alert" className="text-sm font-semibold text-danger">
          {error}
        </p>
      )}
      <Button
        variant="secondary"
        block
        isPending={send.isPending}
        onPress={() => {
          setError(null);
          setAll(true);
          setOpen(true);
        }}
      >
        {t("wallet.refund.button")}
      </Button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={t("wallet.refund.title")}
        footer={
          <Button
            variant="primary"
            size="lg"
            block
            isDisabled={problem !== null}
            onPress={() => {
              // The sheet closes so the money confirm is on top (as for top-ups).
              setOpen(false);
              setConfirming(true);
            }}
          >
            {t("wallet.continue")}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <Chip isSelected={all} onChange={() => setAll(true)}>
              {t("wallet.refund.all", { amount: formatPaise(refundablePaise) })}
            </Chip>
            <Chip
              isSelected={!all}
              onChange={() => {
                setAll(false);
                setRupees(Math.floor(refundablePaise / 100));
              }}
            >
              {t("onboarding.payment.other")}
            </Chip>
          </div>
          {!all && (
            <TextField
              label={t("onboarding.payment.amount")}
              prefix="₹"
              inputMode="numeric"
              value={String(rupees)}
              onChange={(v) => setRupees(Number(v.replace(/\D/g, "").slice(0, 5) || 0))}
              isInvalid={problem !== null}
              errorMessage={
                problem === "exceeds"
                  ? t("wallet.refund.errors.exceeds", { amount: formatPaise(refundablePaise) })
                  : t("wallet.refund.errors.too_small")
              }
            />
          )}
          <p className="text-sm leading-[22px] text-fg-secondary">
            {refundablePaise < balancePaise
              ? t("wallet.refund.partly", {
                  amount: formatPaise(refundablePaise),
                  balance: formatPaise(balancePaise),
                })
              : t("wallet.refund.where")}
          </p>
        </div>
      </Sheet>
      <Dialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title={t("wallet.refund.confirmTitle", { amount })}
        confirmLabel={t("wallet.refund.confirmSend", { amount })}
        cancelLabel={t("wallet.confirmCancel")}
        onConfirm={() =>
          send.mutate(all ? null : amountPaise, {
            onSuccess: (refund) =>
              toast(t("wallet.refund.sent", { amount: formatPaise(refund.amount_paise) })),
            onError: (e) => {
              const key = refundErrorKey(e, navigator.onLine);
              setError(t(`wallet.refund.errors.${key}`, { amount: formatPaise(refundablePaise) }));
            },
          })
        }
      >
        {t("wallet.refund.confirmBody", {
          from: formatPaise(balancePaise),
          to: formatPaise(balancePaise - amountPaise),
        })}
      </Dialog>
    </section>
  );
}
