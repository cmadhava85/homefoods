"use client";

import { useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";

async function send(path: string, method: string, body: object) {
  const res = await authFetch(path, { method, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? res.statusText);
  return json;
}

/** Fix an open order's address text / delivery note (same area; fees unchanged). */
export function AdminOrderDeliveryFix({ publicId }: { publicId: string }) {
  const { t } = useLocale();
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await send(`/admin/orders/${publicId}/delivery`, "PATCH", {
        ...(address.trim() ? { deliveryTargetAddress: address.trim() } : {}),
        ...(note.trim() ? { deliveryNote: note.trim() } : {}),
        reason: reason.trim(),
      });
      setMsg({ ok: true, text: t("admin.fixDeliverySaved") });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details style={{ marginTop: "0.35rem" }}>
      <summary>{t("admin.fixDelivery")}</summary>
      <p className="muted" style={{ margin: "0.3rem 0" }}>
        {t("admin.fixDeliveryHelp")}
      </p>
      <input value={address} maxLength={300} placeholder={t("address.line")} aria-label={t("address.line")} onChange={(e) => setAddress(e.target.value)} />
      <input value={note} maxLength={200} placeholder={t("cart.deliveryNote")} aria-label={t("cart.deliveryNote")} onChange={(e) => setNote(e.target.value)} />
      <input value={reason} maxLength={300} placeholder={t("admin.changeReason")} aria-label={t("admin.changeReason")} onChange={(e) => setReason(e.target.value)} />
      <button
        className="btn sm"
        type="button"
        disabled={busy || reason.trim().length < 3 || (!address.trim() && !note.trim())}
        onClick={() => void save()}
      >
        {t("admin.saveCorrection")}
      </button>
      {msg ? <p className={msg.ok ? "ok" : "err"}>{msg.text}</p> : null}
    </details>
  );
}

type Plate = {
  id: number;
  itemName: string;
  serviceDate: string | null;
  dayOfWeek: number | null;
  mealType: string;
  isAvailable: boolean;
};

/** A kitchen's plates with "Take off sale" / "Put back" (reason required, cook told). */
export function AdminCookMenus({ cookId }: { cookId: string }) {
  const { t } = useLocale();
  const [plates, setPlates] = useState<Plate[] | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    try {
      const res = await authFetch(`/admin/cooks/${cookId}/menus`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? res.statusText);
      setPlates(json.menus as Plate[]);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function toggle(p: Plate) {
    setBusy(p.id);
    setErr(null);
    try {
      await send(`/admin/menus/${p.id}/availability`, "POST", { available: !p.isAvailable, reason: reason.trim() });
      setPlates((cur) => cur?.map((x) => (x.id === p.id ? { ...x, isAvailable: !p.isAvailable } : x)) ?? null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <details
      style={{ marginTop: "0.6rem" }}
      onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open && plates === null) void load();
      }}
    >
      <summary>{t("admin.platesTitle")}</summary>
      <input
        value={reason}
        maxLength={300}
        placeholder={t("admin.changeReason")}
        aria-label={t("admin.changeReason")}
        onChange={(e) => setReason(e.target.value)}
        style={{ margin: "0.4rem 0" }}
      />
      {plates?.length === 0 ? <p className="muted">{t("admin.platesEmpty")}</p> : null}
      <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {(plates ?? []).map((p) => (
          <li key={p.id} className="row" style={{ gap: "0.5rem", alignItems: "center", marginBottom: "0.3rem" }}>
            <span style={{ flex: 1, opacity: p.isAvailable ? 1 : 0.55 }}>
              {p.serviceDate ?? t("admin.platesWeekly")} · {p.mealType} · {p.itemName}
            </span>
            <button
              className="btn sm secondary"
              type="button"
              disabled={busy === p.id || reason.trim().length < 3}
              onClick={() => void toggle(p)}
            >
              {p.isAvailable ? t("admin.plateHide") : t("admin.plateRestore")}
            </button>
          </li>
        ))}
      </ul>
      {err ? <p className="err">{err}</p> : null}
    </details>
  );
}
