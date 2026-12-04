"use client";

import { useState } from "react";
import { bankDetailsError, formatBankNote, parseBankNote } from "@localmeals/domain";
import { useLocale } from "@/components/LocaleProvider";

export type BankError = "holder" | "account" | "ifsc" | null;
export type BankValue = { note: string | null; error: BankError };

const ERR_KEY = {
  holder: "onboard.bankHolderInvalid",
  account: "onboard.bankAccountInvalid",
  ifsc: "onboard.bankIfscInvalid",
} as const;

/**
 * Account holder / account number / IFSC. Emits the formatted note (null when all empty) and
 * which field is wrong. Remount with a new `key` to load saved details.
 */
export function BankAccountFields({
  initial,
  onChange,
  disabled,
  showErrors,
}: {
  initial?: string | null;
  onChange: (v: BankValue) => void;
  disabled?: boolean;
  showErrors?: boolean;
}) {
  const { t } = useLocale();
  const parsed = parseBankNote(initial);
  const [d, setD] = useState({
    holder: parsed?.holder ?? "",
    account: parsed?.account ?? "",
    ifsc: parsed?.ifsc ?? "",
  });
  const empty = !d.holder.trim() && !d.account.trim() && !d.ifsc.trim();
  const error = empty ? null : bankDetailsError(d);

  function set(field: keyof typeof d, value: string) {
    const next = { ...d, [field]: value };
    setD(next);
    const none = !next.holder.trim() && !next.account.trim() && !next.ifsc.trim();
    const err = none ? null : bankDetailsError(next);
    onChange({ note: none || err ? null : formatBankNote(next), error: err });
  }

  return (
    <div className="bank-fields">
      {initial && !parsed ? <p className="muted bank-fields-legacy">{t("onboard.bankCurrent", { note: initial })}</p> : null}
      <input
        value={d.holder}
        maxLength={80}
        autoComplete="name"
        disabled={disabled}
        placeholder={t("onboard.bankHolder")}
        aria-label={t("onboard.bankHolder")}
        aria-invalid={showErrors && error === "holder"}
        onChange={(e) => set("holder", e.target.value)}
      />
      <input
        value={d.account}
        maxLength={22}
        inputMode="numeric"
        autoComplete="off"
        disabled={disabled}
        placeholder={t("onboard.bankAccount")}
        aria-label={t("onboard.bankAccount")}
        aria-invalid={showErrors && error === "account"}
        onChange={(e) => set("account", e.target.value)}
      />
      <input
        value={d.ifsc}
        maxLength={11}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        placeholder={t("onboard.bankIfsc")}
        aria-label={t("onboard.bankIfsc")}
        aria-invalid={showErrors && error === "ifsc"}
        onChange={(e) => set("ifsc", e.target.value.toUpperCase())}
        style={{ textTransform: "uppercase" }}
      />
      {showErrors && error ? <span className="err">{t(ERR_KEY[error])}</span> : null}
    </div>
  );
}
