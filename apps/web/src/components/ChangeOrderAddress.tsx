"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { flagOn, useFeatureFlags } from "@/lib/features";
import { localizeError } from "@localmeals/i18n";

type SavedAddress = {
  id: number;
  label: string;
  line1: string;
  line2?: string | null;
  pinCode: string;
  isDefault?: boolean;
};

function waMeHref(mobile: string, text: string) {
  const digits = mobile.replace(/\D/g, "");
  if (digits.length < 10) return null;
  const e164 = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${e164}?text=${encodeURIComponent(text)}`;
}

export function ChangeOrderAddress({
  publicId,
  cancellable,
  fulfillmentMode,
  cookContactMobile,
  kitchenName,
  onUpdated,
}: {
  publicId: string;
  cancellable?: boolean;
  fulfillmentMode?: string | null;
  cookContactMobile?: string | null;
  kitchenName?: string | null;
  onUpdated?: (address: string) => void;
}) {
  const { t, locale } = useLocale();
  const flags = useFeatureFlags();
  const addressChangeOn = flagOn(flags, "order_address_change_enabled");
  const [open, setOpen] = useState(false);
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [addressId, setAddressId] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const canChange =
    addressChangeOn &&
    Boolean(cancellable) &&
    fulfillmentMode !== "PICKUP" &&
    fulfillmentMode !== "pickup";

  if (!addressChangeOn) return null;

  const waText = [
    `Hi${kitchenName ? ` ${kitchenName}` : ""} — wrong delivery address on order ${publicId}.`,
    "Please check My orders / cook desk for an update, or help me cancel if you can’t deliver to the new pin.",
  ].join(" ");
  const waHref = cookContactMobile ? waMeHref(cookContactMobile, waText) : null;

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoadingList(true);
    setErr(null);
    authFetch("/me/addresses")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error ?? t("error.generic"));
        return (json.addresses as SavedAddress[]) ?? [];
      })
      .then((list) => {
        if (!alive) return;
        setAddresses(list);
        const def = list.find((a) => a.isDefault) ?? list[0];
        if (def) setAddressId(String(def.id));
      })
      .catch((e) => {
        if (alive) setErr(localizeError(locale, (e as Error).message));
      })
      .finally(() => {
        if (alive) setLoadingList(false);
      });
    return () => {
      alive = false;
    };
  }, [open, locale]);

  async function save() {
    if (!addressId) return;
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      const res = await authFetch(`/orders/${publicId}/address`, {
        method: "PATCH",
        body: JSON.stringify({ addressId: Number(addressId) }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      setOk(t("confirmed.changeAddressOk"));
      setOpen(false);
      onUpdated?.(json.deliveryTargetAddress as string);
    } catch (e) {
      const raw = (e as Error).message;
      setErr(localizeError(locale, raw));
    } finally {
      setBusy(false);
    }
  }

  if (!canChange && !waHref) return null;

  return (
    <div className="confirm-address-actions">
      {canChange ? (
        !open ? (
          <button
            type="button"
            className="order-action-link"
            onClick={() => {
              setOk(null);
              setErr(null);
              setOpen(true);
            }}
          >
            {t("confirmed.changeAddress")}
          </button>
        ) : (
          <div className="change-address-panel" role="group" aria-label={t("confirmed.changeAddressTitle")}>
            <p className="change-address-title">{t("confirmed.changeAddressTitle")}</p>
            {loadingList ? (
              <p className="muted">{t("common.loading")}</p>
            ) : addresses.length === 0 ? (
              <p className="muted">
                {t("confirmed.addAddressHint")}{" "}
                <Link href="/account">{t("account.title")}</Link>
              </p>
            ) : (
              <>
                <label className="change-address-field">
                  <span>{t("confirmed.pickAddress")}</span>
                  <select
                    value={addressId}
                    onChange={(e) => setAddressId(e.target.value)}
                    disabled={busy}
                  >
                    {addresses.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label} — {a.line1}
                        {a.line2 ? `, ${a.line2}` : ""} · {a.pinCode}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="muted change-address-hint">{t("confirmed.addAddressHint")}</p>
                <div className="change-address-btns">
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={busy}
                    onClick={() => setOpen(false)}
                  >
                    {t("orders.concernCancel")}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || !addressId}
                    onClick={() => void save()}
                  >
                    {busy ? t("confirmed.changeAddressSaving") : t("confirmed.changeAddressSave")}
                  </button>
                </div>
              </>
            )}
          </div>
        )
      ) : (
        <p className="muted confirm-help">{t("confirmed.changeAddressClosed")}</p>
      )}
      {waHref ? (
        <a className="order-action-link" href={waHref} target="_blank" rel="noreferrer">
          {t("confirmed.messageKitchen")}
        </a>
      ) : null}
      {ok ? <p className="ok">{ok}</p> : null}
      {err ? <p className="err">{err}</p> : null}
    </div>
  );
}
