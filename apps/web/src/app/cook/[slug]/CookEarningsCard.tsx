"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { formatInrAmount } from "@/lib/money";

type Day = {
  businessDate: string;
  orderCount: number;
  grossPaise: number;
  feesPaise: number;
  clawbackPaise: number;
  netPaise: number;
  paidPaise: number;
  openPaise: number;
  status: string;
  reference: string | null;
};
type Totals = Omit<Day, "businessDate" | "status" | "reference">;
type Statement = { from: string; to: string; days: Day[]; totals: Totals };

const COLUMNS = [
  ["orderCount", "cook.earningsOrders"],
  ["grossPaise", "cook.earningsGross"],
  ["feesPaise", "cook.earningsFees"],
  ["clawbackPaise", "cook.earningsClawback"],
  ["netPaise", "cook.earningsNet"],
  ["paidPaise", "cook.earningsPaid"],
  ["openPaise", "cook.earningsOpen"],
] as const;

/** Cook earnings by day (food → fees → clawbacks → net → paid) with CSV download. */
export function CookEarningsCard({ slug }: { slug: string }) {
  const { t } = useLocale();
  const [range, setRange] = useState({ from: "", to: "" });
  const [data, setData] = useState<Statement | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    const qs = new URLSearchParams();
    if (range.from) qs.set("from", range.from);
    if (range.to) qs.set("to", range.to);
    authFetch(`/cooks/${slug}/earnings${qs.size ? `?${qs}` : ""}`)
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error ?? t("error.generic"));
        setData(json as Statement);
        setErr(null);
      })
      .catch((e) => setErr((e as Error).message));
  }, [slug, range, t]);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  const cell = (key: (typeof COLUMNS)[number][0], v: Totals) =>
    key === "orderCount" ? v.orderCount : formatInrAmount(v[key]);

  function downloadCsv() {
    if (!data) return;
    const inr = (p: number) => (p / 100).toFixed(2);
    const header = ["date", "orders", "food_inr", "fees_inr", "clawback_inr", "net_inr", "paid_inr", "due_inr", "status", "reference"];
    const lines = data.days.map((d) =>
      [
        d.businessDate,
        d.orderCount,
        inr(d.grossPaise),
        inr(d.feesPaise),
        inr(d.clawbackPaise),
        inr(d.netPaise),
        inr(d.paidPaise),
        inr(d.openPaise),
        d.status,
        d.reference ?? "",
      ].join(","),
    );
    const url = URL.createObjectURL(new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `earnings-${slug}-${data.from}-to-${data.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="card cook-settings-card">
      <div className="cook-setting-copy" style={{ marginBottom: "0.75rem" }}>
        <strong>{t("cook.earningsTitle")}</strong>
        <span className="muted">{t("cook.earningsHelp")}</span>
      </div>
      <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap", alignItems: "flex-end" }}>
        <label className="order-field">
          {t("cook.earningsFrom")}
          <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        </label>
        <label className="order-field">
          {t("cook.earningsTo")}
          <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        </label>
        <button className="btn sm" type="button" onClick={load}>
          {t("common.update")}
        </button>
        {data?.days.length ? (
          <button className="btn sm secondary" type="button" onClick={downloadCsv}>
            {t("cook.earningsCsv")}
          </button>
        ) : null}
      </div>
      {err ? <p className="err">{err}</p> : null}
      {data && data.days.length === 0 ? (
        <p className="muted">{t("cook.earningsEmpty", { from: data.from, to: data.to })}</p>
      ) : null}
      {data && data.days.length > 0 ? (
        <div style={{ overflowX: "auto", marginTop: "0.6rem" }}>
          <table className="earnings-table">
            <thead>
              <tr>
                <th>{t("cook.earningsDate")}</th>
                {COLUMNS.map(([k, label]) => (
                  <th key={k}>{t(label)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.days.map((d) => (
                <tr key={d.businessDate} title={d.reference ?? undefined}>
                  <td>{d.businessDate}</td>
                  {COLUMNS.map(([k]) => (
                    <td key={k}>{cell(k, d)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>{t("cook.earningsTotal")}</th>
                {COLUMNS.map(([k]) => (
                  <th key={k}>{cell(k, data.totals)}</th>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      ) : null}
    </div>
  );
}
