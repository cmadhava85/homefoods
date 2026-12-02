"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { flagOn, useFeatureFlags } from "@/lib/features";

type CancelPreview = {
  refundPaise: number;
  discountRemovedPaise: number;
  feeKeptPaise: number;
  convenienceFeeKeptPaise?: number;
  creditPartPaise: number;
  remainingDays: number;
};

/** Refund amounts must be exact — keep paise when present (₹59.50, not ₹60). */
function inr(paise: number) {
  const r = paise / 100;
  return r.toLocaleString("en-IN", {
    minimumFractionDigits: paise % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  });
}

export function CancelOrderButton({
  publicId,
  checkoutId,
  cancellable,
  cancelRequestable,
  label,
  className,
  onDone,
  paid,
  dayLabel,
}: {
  publicId?: string;
  checkoutId?: string;
  cancellable?: boolean;
  cancelRequestable?: boolean;
  label?: string;
  className?: string;
  onDone?: (result: { mode?: string }) => void;
  /** Already paid → an instant cancel refunds; let the customer pick credit or bank. */
  paid?: boolean;
  /** One day inside a week plan: skip wording + refund preview (discount adjustment). */
  dayLabel?: string;
}) {
  const router = useRouter();
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [refundTo, setRefundTo] = useState<"SOURCE" | "CREDIT">("SOURCE");
  const flags = useFeatureFlags();
  const [preview, setPreview] = useState<CancelPreview | null>(null);

  // Exact refund before confirming — mirrors the server's week-discount / fee rebalance.
  useEffect(() => {
    if (!confirmOpen || !paid || !publicId || checkoutId) return;
    let alive = true;
    setPreview(null);
    authFetch(`/orders/${publicId}/cancel-preview`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (alive && json) setPreview(json as CancelPreview);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [confirmOpen, paid, publicId, checkoutId]);

  const week = Boolean(checkoutId);
  const skipDay = Boolean(dayLabel) && !week;
  const cancelAfterCutoffOn = flagOn(flags, "cancel_after_cutoff_enabled");
  const asRequest =
    cancelAfterCutoffOn && Boolean(cancelRequestable) && !cancellable;
  if (!cancellable && !asRequest) return null;
  const offerRefundChoice = Boolean(paid) && !asRequest && flagOn(flags, "wallet_credit_enabled");

  const confirmCopy = week
    ? asRequest
      ? t("orders.confirmCancelRequestWeek", { id: checkoutId ?? "" })
      : t("orders.confirmCancelWeek", { id: checkoutId ?? "" })
    : asRequest
      ? t("orders.confirmCancelRequest", { id: publicId ?? "" })
      : skipDay
        ? t("orders.confirmCancelDay", { date: dayLabel ?? "" })
        : t("orders.confirmCancel", { id: publicId ?? "" });

  async function proceedCancel() {
    const target = checkoutId ?? publicId;
    if (!target) return;
    setBusy(true);
    setErr(null);
    try {
      const path = week
        ? `/checkouts/${checkoutId}/cancel`
        : `/orders/${publicId}/cancel`;
      const res = await authFetch(path, {
        method: "POST",
        body: JSON.stringify(offerRefundChoice ? { refundTo } : {}),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      setConfirmOpen(false);
      if (onDone) onDone({ mode: json.mode });
      else router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const defaultLabel = week
    ? asRequest
      ? t("orders.requestCancelWeek")
      : t("orders.cancelWeek")
    : asRequest
      ? t("orders.requestCancel")
      : skipDay
        ? t("orders.cancelDay")
        : t("orders.cancelOne");

  const keepLabel = week
    ? t("orders.keepPlan")
    : skipDay
      ? t("orders.keepDay")
      : t("orders.keepOrder");

  const confirmYesLabel = (() => {
    if (busy) return skipDay ? t("orders.skipping") : t("orders.cancelling");
    if (week && !asRequest) return t("orders.confirmCancelPlanYes");
    if (skipDay && !asRequest) {
      return paid ? t("orders.confirmSkipYes") : t("orders.confirmSkipUnpaid");
    }
    return t("orders.confirmCancelYes");
  })();

  return (
    <span className={`order-action-slot${err ? " has-err" : ""}${confirmOpen ? " confirm-open" : ""}`}>
      {!confirmOpen ? (
        <button
          className={className ?? "btn secondary"}
          type="button"
          disabled={busy}
          onClick={() => {
            setErr(null);
            setConfirmOpen(true);
          }}
        >
          {label ?? defaultLabel}
        </button>
      ) : (
        <div className="cancel-confirm" role="alertdialog" aria-modal="true" aria-labelledby="cancel-confirm-title">
          <p id="cancel-confirm-title" className="cancel-confirm-copy">
            {confirmCopy}
          </p>
          {paid && publicId && !checkoutId ? (
            <div className="cancel-preview" aria-live="polite">
              {!preview ? (
                <p className="muted">{t("cancel.previewLoading")}</p>
              ) : (
                <>
                  <p className="cancel-preview-amount">
                    {t("cancel.previewRefund", { amount: inr(preview.refundPaise) })}
                  </p>
                  {preview.discountRemovedPaise > 0 ? (
                    <p className="muted">
                      {t("cancel.previewDiscount", {
                        amount: inr(preview.discountRemovedPaise),
                        n: preview.remainingDays,
                      })}
                    </p>
                  ) : null}
                  {preview.feeKeptPaise > 0 ? (
                    <p className="muted">{t("cancel.previewFee", { amount: inr(preview.feeKeptPaise) })}</p>
                  ) : null}
                  {(preview.convenienceFeeKeptPaise ?? 0) > 0 ? (
                    <p className="muted">
                      {t("cancel.previewConvenience", { amount: inr(preview.convenienceFeeKeptPaise ?? 0) })}
                    </p>
                  ) : null}
                  {preview.creditPartPaise > 0 && refundTo === "SOURCE" ? (
                    <p className="muted">
                      {t("cancel.previewCreditPart", { amount: inr(preview.creditPartPaise) })}
                    </p>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
          {offerRefundChoice ? (
            <fieldset className="cancel-refund-choice">
              <legend>{t("cancel.refundTitle")}</legend>
              <label>
                <input type="radio" name={`refund-${checkoutId ?? publicId}`} checked={refundTo === "SOURCE"} onChange={() => setRefundTo("SOURCE")} />
                {t("cancel.refundSource")}
              </label>
              <label>
                <input type="radio" name={`refund-${checkoutId ?? publicId}`} checked={refundTo === "CREDIT"} onChange={() => setRefundTo("CREDIT")} />
                {t("cancel.refundCredit")}
              </label>
            </fieldset>
          ) : null}
          <div className="cancel-confirm-actions">
            <button
              className="btn secondary"
              type="button"
              disabled={busy}
              onClick={() => setConfirmOpen(false)}
            >
              {keepLabel}
            </button>
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => void proceedCancel()}
            >
              {confirmYesLabel}
            </button>
          </div>
        </div>
      )}
      {err ? <p className="err order-action-err">{err}</p> : null}
    </span>
  );
}
