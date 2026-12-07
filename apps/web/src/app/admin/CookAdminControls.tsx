"use client";

import { useState } from "react";
import { formatServiceAreas } from "@localmeals/domain";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { AdminCookMenus } from "./AdminOpsFixes";

export type AdminCookFields = {
  id: string;
  kitchenName: string;
  mobileNumber?: string;
  onboardingStatus: string;
  isActive: boolean;
  pinCode?: string;
  areaName?: string | null;
  serviceAreas?: Array<{ name: string | null; pinCode: string }>;
  lat?: string | null;
};

type Action = "REJECT" | "SUSPEND" | "REINSTATE" | "REOPEN";

const KEYS = {
  REJECT: { label: "admin.statusReject", prompt: "admin.promptReject", done: "admin.doneReject" },
  SUSPEND: { label: "admin.statusSuspend", prompt: "admin.promptSuspend", done: "admin.doneSuspend" },
  REINSTATE: { label: "admin.statusReinstate", prompt: "admin.promptReinstate", done: "admin.doneReinstate" },
  REOPEN: { label: "admin.statusReopen", prompt: "admin.promptReopen", done: "admin.doneReopen" },
} as const;

/** Ops status actions (reason required, WhatsApps the cook) + correction of enrollment details. */
export function CookAdminControls({ cook, onChanged }: { cook: AdminCookFields; onChanged: (msg: string) => void }) {
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [name, setName] = useState(cook.kitchenName);
  const [pin, setPin] = useState(cook.pinCode ?? "");
  const [mobile, setMobile] = useState(cook.mobileNumber ?? "");
  const [areaName, setAreaName] = useState(cook.areaName ?? "");
  const [areas, setAreas] = useState(formatServiceAreas(cook.serviceAreas ?? []));
  const [clearLocation, setClearLocation] = useState(false);
  const [reason, setReason] = useState("");

  const actions: Action[] =
    cook.onboardingStatus === "LIVE"
      ? [cook.isActive ? "SUSPEND" : "REINSTATE"]
      : cook.onboardingStatus === "REJECTED"
        ? ["REOPEN"]
        : ["REJECT"];

  async function run(path: string, method: string, body: object, done: string) {
    setBusy(true);
    setErr(null);
    try {
      const res = await authFetch(path, { method, body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      onChanged(done);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function setStatus(action: Action) {
    const why = window.prompt(t(KEYS[action].prompt, { kitchen: cook.kitchenName }));
    if (!why?.trim()) return;
    void run(
      `/admin/cooks/${cook.id}/status`,
      "POST",
      { action, reason: why.trim() },
      t(KEYS[action].done, { kitchen: cook.kitchenName }),
    );
  }

  function saveProfile() {
    const body: Record<string, unknown> = { reason: reason.trim() };
    if (name.trim() !== cook.kitchenName) body.kitchenName = name.trim();
    if (pin.trim() !== (cook.pinCode ?? "")) body.pinCode = pin.trim();
    if (mobile.trim() && mobile.trim() !== (cook.mobileNumber ?? "")) {
      if (!window.confirm(t("admin.confirmCookMobile", { mobile: mobile.trim() }))) return;
      body.mobileNumber = mobile.trim();
    }
    if (areaName.trim() !== (cook.areaName ?? "")) body.areaName = areaName.trim() || null;
    if (areas.trim() !== formatServiceAreas(cook.serviceAreas ?? [])) body.serviceAreas = areas.trim();
    if (clearLocation) body.clearLocation = true;
    void run(`/admin/cooks/${cook.id}`, "PATCH", body, t("admin.cookCorrected", { kitchen: name.trim() }));
  }

  return (
    <>
      <div className="actions">
        {actions.map((a) => (
          <button key={a} className="btn secondary" type="button" disabled={busy} onClick={() => setStatus(a)}>
            {t(KEYS[a].label)}
          </button>
        ))}
      </div>
      <details style={{ marginTop: "0.6rem" }}>
        <summary>{t("admin.correctCook")}</summary>
        <label className="order-field">
          {t("onboard.kitchenName")}
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="order-field" style={{ marginTop: "0.55rem" }}>
          {t("onboard.mobile")}
          <input value={mobile} maxLength={16} inputMode="tel" onChange={(e) => setMobile(e.target.value)} />
        </label>
        <label className="order-field" style={{ marginTop: "0.55rem" }}>
          {t("onboard.pin")}
          <input value={pin} inputMode="numeric" maxLength={6} onChange={(e) => setPin(e.target.value)} />
        </label>
        <label className="order-field" style={{ marginTop: "0.55rem" }}>
          {t("onboard.areaName")}
          <input value={areaName} maxLength={80} onChange={(e) => setAreaName(e.target.value)} />
        </label>
        <label className="order-field" style={{ marginTop: "0.55rem" }}>
          {t("onboard.serviceAreas")}
          <textarea value={areas} rows={2} maxLength={600} onChange={(e) => setAreas(e.target.value)} />
        </label>
        <label className="muted" style={{ display: "flex", gap: "0.45rem", alignItems: "center", marginTop: "0.55rem" }}>
          <input
            type="checkbox"
            checked={clearLocation}
            disabled={!cook.lat}
            onChange={(e) => setClearLocation(e.target.checked)}
          />
          {cook.lat ? t("admin.clearLocation") : t("cook.locationMissing")}
        </label>
        <label className="order-field" style={{ marginTop: "0.55rem" }}>
          {t("admin.changeReason")}
          <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </label>
        <div className="actions">
          <button className="btn" type="button" disabled={busy || reason.trim().length < 5} onClick={saveProfile}>
            {busy ? t("admin.saving") : t("admin.saveCorrection")}
          </button>
        </div>
      </details>
      <AdminCookMenus cookId={cook.id} />
      {err ? <p className="err">{err}</p> : null}
    </>
  );
}
