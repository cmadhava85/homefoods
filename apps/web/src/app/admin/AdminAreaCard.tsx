"use client";

import { useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";

/** Add a neighbourhood name India Post doesn't list, so customers can find it in area search. */
export function AdminAreaCard() {
  const { t } = useLocale();
  const [name, setName] = useState("");
  const [pinCode, setPinCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await authFetch("/admin/areas", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), pinCode: pinCode.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? res.statusText);
      setMsg(t(json.added ? "admin.areaAdded" : "admin.areaExists", { area: json.name, pin: json.pinCode }));
      setName("");
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={(e) => void save(e)} style={{ marginTop: "1rem" }}>
      <strong>{t("admin.areaTitle")}</strong>
      <p className="muted" style={{ margin: "0.35rem 0 0.5rem" }}>
        {t("admin.areaBlurb")}
      </p>
      <div className="row" style={{ gap: "0.5rem", flexWrap: "wrap" }}>
        <input
          value={name}
          maxLength={80}
          placeholder={t("admin.areaName")}
          aria-label={t("admin.areaName")}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          value={pinCode}
          maxLength={6}
          inputMode="numeric"
          placeholder="600129"
          aria-label={t("address.pin")}
          onChange={(e) => setPinCode(e.target.value)}
        />
        <button className="btn sm" type="submit" disabled={busy || name.trim().length < 2 || !/^\d{6}$/.test(pinCode.trim())}>
          {t("admin.areaAdd")}
        </button>
      </div>
      {msg ? <p className="ok">{msg}</p> : null}
      {err ? <p className="err">{err}</p> : null}
    </form>
  );
}
