"use client";

import { useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { BankAccountFields, type BankValue } from "@/components/BankAccountFields";

type Payout = { payoutUpiId: string | null; payoutAccountNote: string | null; linkedAccount: boolean };

/** Cook keeps their own UPI / bank note current (audited; WhatsApp alert on change). */
export function CookPayoutCard({ slug }: { slug: string }) {
  const { t } = useLocale();
  const [upi, setUpi] = useState("");
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [bank, setBank] = useState<BankValue>({ note: null, error: null });
  const [bankTouched, setBankTouched] = useState(false);
  const [loads, setLoads] = useState(0);
  const [linked, setLinked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  function apply(p: Payout) {
    setUpi(p.payoutUpiId ?? "");
    setSavedNote(p.payoutAccountNote);
    setBank({ note: null, error: null });
    setBankTouched(false);
    setLoads((n) => n + 1);
    setLinked(p.linkedAccount);
  }

  useEffect(() => {
    let cancelled = false;
    authFetch(`/cooks/${slug}/payout-details`)
      .then(async (r) => {
        if (r.ok && !cancelled) apply((await r.json()) as Payout);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [slug]);

  async function save() {
    if (bank.error) {
      setErr(t("onboard.bankIncomplete"));
      return;
    }
    if (!window.confirm(t("cook.payoutConfirm"))) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await authFetch(`/cooks/${slug}/payout-details`, {
        method: "PUT",
        // Untouched fields keep the saved details (including an older free-text note).
        body: JSON.stringify({ payoutUpiId: upi.trim() || null, payoutAccountNote: bankTouched ? bank.note : savedNote }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      apply(json as Payout);
      setMsg(t("cook.payoutSaved"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card cook-settings-card">
      <div className="cook-setting-copy" style={{ marginBottom: "0.75rem" }}>
        <strong>{t("cook.payoutTitle")}</strong>
        <span className="muted">{t("cook.payoutHelp")}</span>
        {linked ? <span className="ok">{t("cook.payoutLinked")}</span> : null}
      </div>
      <div className="cook-identity-fields">
        <label>
          <span className="muted">{t("onboard.upi")}</span>
          <input
            value={upi}
            maxLength={80}
            inputMode="email"
            spellCheck={false}
            autoComplete="off"
            placeholder="name@upi"
            onChange={(e) => setUpi(e.target.value)}
          />
        </label>
        <div>
          <span className="muted">{t("onboard.bankNote")}</span>
          <BankAccountFields key={loads} initial={savedNote} onChange={(v) => {
              setBank(v);
              setBankTouched(true);
            }}
            showErrors
          />
        </div>
        <button type="button" className="btn sm" disabled={busy} onClick={() => void save()}>
          {busy ? "…" : t("cook.payoutSave")}
        </button>
      </div>
      {err ? <p className="err">{err}</p> : null}
      {msg ? <p className="ok">{msg}</p> : null}
    </div>
  );
}
