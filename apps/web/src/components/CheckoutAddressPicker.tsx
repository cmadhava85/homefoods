"use client";

import { useEffect, useId, useState } from "react";
import { ADDRESS_LINE_MAX } from "@localmeals/domain";
import { authFetch } from "@/lib/auth";
import { AreaPinInput, pinNear } from "@/components/AreaPinInput";
import { useLocale } from "@/components/LocaleProvider";
import { validateAddressLine, validatePin } from "@localmeals/i18n";

export type SavedAddress = {
  id: number;
  label: string;
  line1: string;
  line2?: string | null;
  pinCode: string;
  lat?: string | number | null;
  lng?: string | number | null;
  isDefault: boolean;
};

type Label = "HOME" | "OFFICE" | "OTHER";

function addressLabelKey(label: string): "address.home" | "address.office" | "address.other" | null {
  if (label === "HOME") return "address.home";
  if (label === "OFFICE") return "address.office";
  if (label === "OTHER") return "address.other";
  return null;
}

function readDeviceLocation(): Promise<{ lat: number; lng: number } | null> {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60_000 },
    );
  });
}

export function CheckoutAddressPicker({
  addresses,
  addressId,
  onChange,
  onCreated,
  required,
  compact = false,
}: {
  addresses: SavedAddress[];
  addressId: string;
  onChange: (id: string) => void;
  onCreated: (addr: SavedAddress) => void;
  required: boolean;
  /** Keep add-form closed until tapped so kitchen menu stays above the fold. */
  compact?: boolean;
}) {
  const { t } = useLocale();
  // Unique per mount — kitchen page can render two pickers; shared name unchecks the other.
  const radioName = `checkout-delivery-address-${useId()}`;
  // Always open the form when the customer has no saved address yet.
  const [showAdd, setShowAdd] = useState(addresses.length === 0);
  const [label, setLabel] = useState<Label>("HOME");
  const [line1, setLine1] = useState("");
  const [line2, setLine2] = useState("");
  const [pinCode, setPinCode] = useState("");
  // Prefill from the area the customer searched on Discover (never assume one).
  useEffect(() => {
    try {
      const saved = localStorage.getItem("lm_pin");
      if (saved && /^\d{6}$/.test(saved)) setPinCode((cur) => cur || saved);
    } catch {
      /* ignore */
    }
  }, []);
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<{ line?: string; pin?: string }>({});

  useEffect(() => {
    if (addresses.length === 0) setShowAdd(true);
  }, [addresses.length]);

  async function captureLocation() {
    setLocating(true);
    setErr(null);
    try {
      const next = await readDeviceLocation();
      setCoords(next);
      if (!next) setErr(t("address.locationHint"));
      else if (!/^\d{6}$/.test(pinCode.trim())) {
        const pin = await pinNear(next.lat, next.lng);
        if (pin) setPinCode(pin);
      }
    } finally {
      setLocating(false);
    }
  }

  async function saveNew() {
    const lineKey = validateAddressLine(line1);
    const pinKey = validatePin(pinCode);
    setFieldErr({
      line: lineKey ? t(lineKey) : undefined,
      pin: pinKey ? t(pinKey) : undefined,
    });
    if (lineKey || pinKey) return;

    setBusy(true);
    setErr(null);
    try {
      // Prefer already-captured GPS; otherwise try once (deny = still save with area centre).
      const geo = coords ?? (await readDeviceLocation());
      const res = await authFetch("/me/addresses", {
        method: "POST",
        body: JSON.stringify({
          label,
          line1,
          line2: line2.trim() || null,
          pinCode: pinCode.trim(),
          isDefault: addresses.length === 0,
          ...(geo ? { lat: geo.lat, lng: geo.lng } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not save address");
      onCreated(json as SavedAddress);
      onChange(String(json.id));
      setShowAdd(false);
      setLine1("");
      setLine2("");
      setCoords(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save address");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`checkout-address${compact ? " is-compact" : ""}`}>
      {addresses.length > 0 ? (
        <fieldset className="checkout-address-list">
          <legend className="checkout-address-legend">
            {t("address.deliverTo")}
            {required ? " *" : ""}
          </legend>
          <div className="checkout-address-options" role="radiogroup" aria-required={required || undefined}>
            {addresses.map((a) => {
              const id = String(a.id);
              const selected = addressId === id;
              return (
                <label
                  key={a.id}
                  className={`checkout-address-option${selected ? " is-selected" : ""}`}
                  onClick={() => {
                    if (!selected) onChange(id);
                  }}
                >
                  <input
                    type="radio"
                    name={radioName}
                    value={id}
                    checked={selected}
                    onChange={() => onChange(id)}
                    required={required}
                  />
                  <span className="checkout-address-option-body">
                    <span className="checkout-address-option-title">
                      {(() => {
                        const key = addressLabelKey(a.label);
                        return key ? t(key) : a.label;
                      })()}
                      {a.isDefault ? (
                        <span className="checkout-address-option-badge">{t("account.defaultBadge")}</span>
                      ) : null}
                    </span>
                    <span className="checkout-address-option-line">{a.line1}</span>
                    {a.line2 ? (
                      <span className="checkout-address-option-line muted">{a.line2}</span>
                    ) : null}
                    {a.pinCode ? (
                      <span className="checkout-address-option-area muted">
                        {t("address.pin")} {a.pinCode}
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </div>
          {!addressId && required ? (
            <p className="muted checkout-address-pick-hint">{t("address.choose")}</p>
          ) : null}
        </fieldset>
      ) : (
        <div className="checkout-address-empty">
          <div className="checkout-address-empty-copy">
            <strong>
              {t("address.deliverTo")}
              {required ? " *" : ""}
            </strong>
            <p className="muted">{t("address.needOne")}</p>
          </div>
          {!showAdd ? (
            <button className="btn sm" type="button" onClick={() => setShowAdd(true)}>
              {t("address.add")}
            </button>
          ) : null}
        </div>
      )}
      {!showAdd && addresses.length > 0 ? (
        <button
          className="btn sm secondary checkout-address-add-btn"
          type="button"
          onClick={() => setShowAdd(true)}
        >
          {t("address.add")}
        </button>
      ) : null}
      {showAdd ? (
        <div className="checkout-address-add">
          <div className="field-row checkout-address-add-row">
            <select
              value={label}
              onChange={(e) => setLabel(e.target.value as Label)}
              aria-label={t("address.label")}
            >
              <option value="HOME">{t("address.home")}</option>
              <option value="OFFICE">{t("address.office")}</option>
              <option value="OTHER">{t("address.other")}</option>
            </select>
            <label className="checkout-address-field">
              <span className="checkout-address-label">{t("address.pin")}</span>
              <AreaPinInput
                id="checkout-pin"
                value={pinCode}
                onChange={setPinCode}
                invalid={Boolean(fieldErr.pin)}
                describedBy={fieldErr.pin ? "checkout-pin-err" : undefined}
              />
            </label>
          </div>
          {fieldErr.pin ? (
            <p className="err" id="checkout-pin-err">
              {fieldErr.pin}
            </p>
          ) : null}
          <label className="checkout-address-field">
            <span className="checkout-address-label">{t("address.line")}</span>
            <input
              id="checkout-line1"
              type="text"
              value={line1}
              maxLength={ADDRESS_LINE_MAX}
              onChange={(e) => setLine1(e.target.value)}
              aria-invalid={Boolean(fieldErr.line)}
              aria-describedby={fieldErr.line ? "checkout-line-err" : undefined}
            />
          </label>
          {fieldErr.line ? (
            <p className="err" id="checkout-line-err">
              {fieldErr.line}
            </p>
          ) : null}
          <label className="checkout-address-field" style={{ marginTop: "0.35rem" }}>
            <span className="checkout-address-label">{t("address.line2")}</span>
            <input
              id="checkout-line2"
              type="text"
              value={line2}
              maxLength={ADDRESS_LINE_MAX}
              onChange={(e) => setLine2(e.target.value)}
              placeholder={t("address.line2Placeholder")}
            />
          </label>
          <p className="muted" style={{ margin: "0.35rem 0 0", fontSize: "0.85rem" }}>
            {t("address.locationHint")}
            {coords ? ` · ✓ ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}` : ""}
          </p>
          <div
            className={`checkout-address-add-actions${
              addresses.length === 0 ? " is-required" : ""
            }`}
          >
            <button
              className="btn sm secondary"
              type="button"
              disabled={locating || busy}
              onClick={() => void captureLocation()}
            >
              {locating ? t("address.locating") : t("address.useLocation")}
            </button>
            {addresses.length > 0 ? (
              <button
                className="btn sm secondary"
                type="button"
                onClick={() => {
                  setShowAdd(false);
                  setErr(null);
                  setFieldErr({});
                  setCoords(null);
                }}
              >
                {t("address.cancel")}
              </button>
            ) : null}
            <button
              className="btn sm"
              type="button"
              disabled={busy || line1.trim().length < 5}
              onClick={() => void saveNew()}
            >
              {busy ? t("address.saving") : t("address.save")}
            </button>
          </div>
        </div>
      ) : null}
      {err ? <p className="err">{err}</p> : null}
    </div>
  );
}
