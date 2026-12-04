/** Cook bank payout details, kept in `payout_account_note` as "Name · A/c 1234… · IFSC ABCD0123456". */
export type BankDetails = { holder: string; account: string; ifsc: string };

const NOTE_RE = /^(.{2,80}) · A\/c (\d{9,18}) · IFSC ([A-Z]{4}0[A-Z0-9]{6})$/;

export function cleanBankDetails(d: BankDetails): BankDetails {
  return {
    holder: d.holder.replace(/\s+/g, " ").trim(),
    account: d.account.replace(/[\s-]/g, ""),
    ifsc: d.ifsc.replace(/\s/g, "").toUpperCase(),
  };
}

/** Which field is wrong, or null when all three are valid. */
export function bankDetailsError(d: BankDetails): "holder" | "account" | "ifsc" | null {
  const c = cleanBankDetails(d);
  if (c.holder.length < 2 || c.holder.length > 80 || c.holder.includes("·")) return "holder";
  if (!/^\d{9,18}$/.test(c.account)) return "account";
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(c.ifsc)) return "ifsc";
  return null;
}

export function formatBankNote(d: BankDetails): string {
  const c = cleanBankDetails(d);
  return `${c.holder} · A/c ${c.account} · IFSC ${c.ifsc}`;
}

/** Structured details from a note, or null for free text (older / ops-entered notes). */
export function parseBankNote(note: string | null | undefined): BankDetails | null {
  const m = note?.trim().match(NOTE_RE);
  return m ? { holder: m[1]!, account: m[2]!, ifsc: m[3]! } : null;
}
