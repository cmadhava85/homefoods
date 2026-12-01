"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { localizedDishName } from "@localmeals/i18n";
import { useLocale } from "@/components/LocaleProvider";
import { flagOn, useFeatureFlags } from "@/lib/features";
import { formatInrAmount } from "@/lib/money";

/** Server-calculated price from `/orders/quote` or `/orders/batch/quote`. */
export type CheckoutQuote = {
  lines: Array<{
    menuItemId: number;
    itemName: string;
    itemNameTa: string | null;
    serviceDate: string;
    qty: number;
    foodPaise: number;
  }>;
  foodDiscountPaise: number;
  deliveryPaise: number;
  platformFeePaise: number;
  convenienceFeePaise: number;
  creditAppliedPaise: number;
  chargePaise: number;
  feeBps: number;
  creditBalancePaise: number;
};

export type QuoteChoice = { useCredit: boolean; paymentMethod: "LINK" | "UPI_QR" };

export type ConfirmPayChoice = QuoteChoice & {
  expectedCreditPaise: number;
  expectedChargePaise: number;
};

/**
 * `requote`: the price or credit changed — show the message and fetch a new quote.
 * `retry`: the connection dropped — show the message and let the customer send the same request
 * again (same idempotency key, so a duplicate order is never created).
 */
export type ConfirmPayResult = { requote?: string; retry?: string } | void;

export type ConfirmPaySummary = {
  fulfillmentMode: string;
  cutoff?: string | null;
  /** Child Pays: the payer's phone pays, so the customer's credit is not offered. */
  childPays?: boolean;
};

/**
 * Confirm-before-pay. Every amount comes from the server quote, and the order is placed only for
 * the amount shown here. If the price changes before the order is created, `onConfirm` returns a
 * message and the dialog shows the updated quote for another review.
 */
export function ConfirmPayDialog({
  summary,
  busy,
  requestQuote,
  onConfirm,
  onCancel,
}: {
  summary: ConfirmPaySummary;
  busy?: boolean;
  requestQuote: (choice: QuoteChoice) => Promise<CheckoutQuote>;
  onConfirm: (choice: ConfirmPayChoice) => Promise<ConfirmPayResult>;
  onCancel: () => void;
}) {
  const { t, locale } = useLocale();
  const flags = useFeatureFlags();
  const creditOn = flagOn(flags, "wallet_credit_enabled") && !summary.childPays;
  const qrOn = flagOn(flags, "upi_qr_pickup_enabled") && summary.fulfillmentMode === "PICKUP";

  const [useCredit, setUseCredit] = useState(true);
  const [method, setMethod] = useState<"LINK" | "UPI_QR">(qrOn ? "UPI_QR" : "LINK");
  const [attempt, setAttempt] = useState(0);
  const [quote, setQuote] = useState<CheckoutQuote | null>(null);
  const [loading, setLoading] = useState(true);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const effectiveMethod = qrOn ? method : "LINK";
  const wantCredit = creditOn && useCredit;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setQuoteErr(null);
    requestQuote({ useCredit: wantCredit, paymentMethod: effectiveMethod })
      .then((next) => {
        if (cancelled) return;
        setQuote(next);
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setQuote(null);
        setLoading(false);
        setQuoteErr(e instanceof Error && e.message ? e.message : t("confirm.quoteFailed"));
      });
    return () => {
      cancelled = true;
    };
    // requestQuote is recreated on every parent render; re-quote only when the choice changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantCredit, effectiveMethod, attempt]);

  async function confirm() {
    if (!quote || loading) return;
    setNotice(null);
    const result = await onConfirm({
      useCredit: quote.creditAppliedPaise > 0,
      paymentMethod: effectiveMethod,
      expectedCreditPaise: quote.creditAppliedPaise,
      expectedChargePaise: quote.chargePaise,
    });
    if (result?.requote) {
      setNotice(result.requote);
      setAttempt((a) => a + 1);
    } else if (result?.retry) {
      setNotice(result.retry);
    }
  }

  const ready = Boolean(quote) && !loading;
  const toPay = quote?.chargePaise ?? 0;
  const credit = quote?.creditAppliedPaise ?? 0;
  const balance = quote?.creditBalancePaise ?? 0;

  return (
    <div className="confirm-pay-backdrop" role="presentation" onClick={busy ? undefined : onCancel}>
      <section
        className="card confirm-pay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-pay-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="confirm-pay-title">{t("confirm.title")}</h2>
        {notice ? (
          <p className="err" role="alert">
            {notice}
          </p>
        ) : null}
        {quote ? (
          <>
            <ul className="confirm-pay-rows">
              {quote.lines.map((line, i) => (
                <li key={`${line.serviceDate}-${line.menuItemId}-${i}`}>
                  <span>
                    {line.serviceDate} · {line.qty}× {localizedDishName(locale, line)}
                  </span>
                  <span>₹{formatInrAmount(line.foodPaise)}</span>
                </li>
              ))}
            </ul>
            <dl className="confirm-pay-sum">
              {quote.foodDiscountPaise > 0 ? (
                <div>
                  <dt>
                    {t("confirm.weekOff")}
                    <small className="muted">{t("confirm.weekOffHelp")}</small>
                  </dt>
                  <dd>−₹{formatInrAmount(quote.foodDiscountPaise)}</dd>
                </div>
              ) : null}
              <div>
                <dt>{t("confirm.delivery")}</dt>
                <dd>₹{formatInrAmount(quote.deliveryPaise)}</dd>
              </div>
              {quote.platformFeePaise > 0 ? (
                <div>
                  <dt>{t("confirm.platform")}</dt>
                  <dd>₹{formatInrAmount(quote.platformFeePaise)}</dd>
                </div>
              ) : null}
              {quote.convenienceFeePaise > 0 ? (
                <div>
                  <dt>
                    {t("confirm.fee")}
                    <small className="muted">
                      {t("confirm.feeHelp", { pct: `${(quote.feeBps / 100).toFixed(2)}%` })}
                    </small>
                  </dt>
                  <dd>₹{formatInrAmount(quote.convenienceFeePaise)}</dd>
                </div>
              ) : null}
              {credit > 0 ? (
                <div>
                  <dt>{t("confirm.credit")}</dt>
                  <dd>−₹{formatInrAmount(credit)}</dd>
                </div>
              ) : null}
              <div className="confirm-pay-total">
                <dt>{t("confirm.total")}</dt>
                <dd>{ready ? `₹${formatInrAmount(toPay)}` : "—"}</dd>
              </div>
            </dl>
          </>
        ) : null}

        {loading ? (
          <p className="muted" role="status">
            {t("confirm.quoteLoading")}
          </p>
        ) : null}
        {quoteErr ? (
          <div>
            <p className="err" role="alert">
              {quoteErr}
            </p>
            <button
              type="button"
              className="btn sm secondary"
              onClick={() => setAttempt((a) => a + 1)}
            >
              {t("confirm.quoteRetry")}
            </button>
          </div>
        ) : null}

        {creditOn && balance > 0 ? (
          <label className="confirm-pay-check">
            <input
              type="checkbox"
              checked={useCredit}
              disabled={loading}
              onChange={(e) => setUseCredit(e.target.checked)}
            />
            {t("confirm.useCredit", { amount: formatInrAmount(balance) })}
          </label>
        ) : null}

        {qrOn && toPay > 0 ? (
          <fieldset className="confirm-pay-method" disabled={loading}>
            <legend>{t("confirm.payMethod")}</legend>
            <label>
              <input type="radio" name="pay-method" checked={method === "UPI_QR"} onChange={() => setMethod("UPI_QR")} />
              {t("confirm.payQr")}
            </label>
            <label>
              <input type="radio" name="pay-method" checked={method === "LINK"} onChange={() => setMethod("LINK")} />
              {t("confirm.payLink")}
            </label>
          </fieldset>
        ) : null}

        {summary.cutoff ? <p className="muted">{t("confirm.cutoff", { time: summary.cutoff })}</p> : null}
        {quote && new Set(quote.lines.map((l) => l.serviceDate)).size > 1 ? (
          <p className="muted">{t("confirm.weekCancelNote")}</p>
        ) : null}
        <p className="muted confirm-pay-legal">
          {t("confirm.agreeTerms")}{" "}
          <Link href="/legal/terms" target="_blank" rel="noopener noreferrer">
            {t("confirm.termsLink")}
          </Link>
          {" · "}
          <Link href="/legal/refunds" target="_blank" rel="noopener noreferrer">
            {t("confirm.policy")}
          </Link>
        </p>

        <div className="confirm-pay-actions">
          <button type="button" className="btn secondary" onClick={onCancel} disabled={busy}>
            {t("confirm.back")}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || !ready}
            onClick={() => void confirm()}
          >
            {loading
              ? t("confirm.quoteLoading")
              : !quote
                ? t("confirm.priceUnavailable")
                : toPay === 0 && credit > 0
                  ? t("confirm.ctaCredit")
                  : t("confirm.cta", { amount: formatInrAmount(toPay) })}
          </button>
        </div>
      </section>
    </div>
  );
}
