"use client";

import { useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { apiFetch } from "@/lib/http";
import { authFetch } from "@/lib/auth";

type LeaveResult = {
  leaveFrom: string | null;
  leaveTo: string | null;
  ordersInLeave: Array<{ publicId: string; serviceDate: string; status: string }>;
};

/** Plan holidays: no new orders for a date range (customers see the kitchen as closed). */
export function CookLeaveCard({ slug }: { slug: string }) {
  const { t } = useLocale();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [current, setCurrent] = useState<{ from: string; to: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch(`/kitchens/${slug}/menu`)
      .then(async (r) => {
        if (!r.ok || cancelled) return;
        const cook = (await r.json()).cook as { leaveFrom?: string | null; leaveTo?: string | null };
        if (cook?.leaveFrom && cook.leaveTo) {
          setCurrent({ from: cook.leaveFrom, to: cook.leaveTo });
          setFrom(cook.leaveFrom);
          setTo(cook.leaveTo);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [slug]);

  async function save(clear: boolean) {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await authFetch(`/cooks/${slug}/leave`, {
        method: "PUT",
        body: JSON.stringify(clear ? { from: null, to: null } : { from: from || null, to: to || null }),
      });
      const json = (await res.json()) as LeaveResult & { error?: string };
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      if (json.leaveFrom && json.leaveTo) {
        setCurrent({ from: json.leaveFrom, to: json.leaveTo });
        setMsg(
          json.ordersInLeave.length
            ? t("cook.leaveSavedWithOrders", { n: json.ordersInLeave.length })
            : t("cook.leaveSaved", { from: json.leaveFrom, to: json.leaveTo }),
        );
      } else {
        setCurrent(null);
        setFrom("");
        setTo("");
        setMsg(t("cook.leaveCleared"));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card cook-settings-card">
      <div className="cook-setting-copy" style={{ marginBottom: "0.75rem" }}>
        <strong>{t("cook.leaveTitle")}</strong>
        <span className="muted">{t("cook.leaveHelp")}</span>
        {current ? <span className="ok">{t("cook.leaveCurrent", { from: current.from, to: current.to })}</span> : null}
      </div>
      <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap", alignItems: "flex-end" }}>
        <label className="order-field">
          {t("cook.leaveFrom")}
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="order-field">
          {t("cook.leaveTo")}
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button className="btn sm" type="button" disabled={busy || !from || !to} onClick={() => void save(false)}>
          {t("cook.leaveSave")}
        </button>
        {current ? (
          <button className="btn sm secondary" type="button" disabled={busy} onClick={() => void save(true)}>
            {t("cook.leaveClear")}
          </button>
        ) : null}
      </div>
      {err ? <p className="err">{err}</p> : null}
      {msg ? <p className="ok">{msg}</p> : null}
    </div>
  );
}
