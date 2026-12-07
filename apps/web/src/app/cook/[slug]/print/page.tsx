"use client";

import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { RequireAuth } from "@/components/RequireAuth";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { flagOn, loadFeatureFlags } from "@/lib/features";
import { prepTotals } from "@/lib/cookPrep";
import { errorText, readJson } from "@/lib/http";
import type { Manifest } from "../types";

const ACTIVE = new Set(["PAID", "COOKING", "PACKED", "DISPATCHED", "RIDER_ASSIGNED"]);

/** Printable kitchen sheet: dish totals to cook + one packing label per order. */
function PrintSheet() {
  const { t } = useLocale();
  const { slug } = useParams<{ slug: string }>();
  const params = useSearchParams();
  const meal = params.get("meal") ?? "LUNCH";
  const date = params.get("date") ?? "";
  const [data, setData] = useState<(Manifest & { serviceDate?: string; mealLabel?: string }) | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const qs = new URLSearchParams({ meal, ...(date ? { date } : {}) });
    loadFeatureFlags()
      .then((flags) => {
        if (!flagOn(flags, "cook_print_sheet_enabled")) throw new Error(t("cook.printOff"));
        return authFetch(`/cooks/${slug}/manifest?${qs}`);
      })
      .then(async (r) => {
        const json = await readJson(r);
        if (!r.ok) throw new Error(errorText(json, t("cook.loadFailed")));
        setData(json as typeof data);
      })
      .catch((e) => setErr((e as Error).message));
  }, [slug, meal, date, t]);

  if (err) return <p className="err">{err}</p>;
  if (!data) return <p className="muted">{t("common.loading")}</p>;

  const orders = data.orders.filter((o) => ACTIVE.has(o.status));
  const dishes = prepTotals(data.orders);
  return (
    <main className="cook-print">
      <div className="cook-print-actions">
        <button className="btn" type="button" onClick={() => window.print()}>
          {t("cook.printNow")}
        </button>
      </div>
      <h1>
        {[data.cook.kitchenName, data.mealLabel ?? meal, data.serviceDate ?? date].filter(Boolean).join(" · ")}
      </h1>
      <h2>{t("cook.printDishes")}</h2>
      <table className="cook-print-table">
        <tbody>
          {dishes.map((d) => (
            <tr key={d.itemName}>
              <td>{d.itemName}</td>
              <td>
                <strong>{d.plates}</strong>
                {d.lessSpicy ? ` (${t("cart.lessSpice")}: ${d.lessSpicy})` : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>{t("cook.printLabels", { n: orders.length })}</h2>
      <div className="cook-print-labels">
        {orders.map((o) => (
          <div key={o.publicId} className="cook-print-label">
            <strong>#{o.publicId.slice(-4)}</strong> · {o.qty}× {o.itemName}
            {o.spice === "LESS" ? ` · ${t("cart.lessSpice")}` : ""}
            <div>
              {o.fulfillmentMode === "PICKUP" ? t("cook.printPickup") : o.deliveryTargetAddress}
            </div>
            {o.deliveryNote ? (
              <div>
                {t("cart.deliveryNote")}: {o.deliveryNote}
              </div>
            ) : null}
            <div>{o.customerMobile}</div>
          </div>
        ))}
      </div>
    </main>
  );
}

export default function CookPrintPage() {
  return (
    <RequireAuth role="COOK">
      <Suspense fallback={null}>
        <PrintSheet />
      </Suspense>
    </RequireAuth>
  );
}
