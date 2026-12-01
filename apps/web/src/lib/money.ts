/** Display helper — paise → Indian rupee string (UX-U10). */
export function formatInr(paise: number): string {
  const roundedPaise = Math.round(Number(paise) || 0);
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: roundedPaise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(roundedPaise / 100);
}

/** Bare number without currency symbol (when ₹ is shown separately). */
export function formatInrAmount(paise: number): string {
  const roundedPaise = Math.round(Number(paise) || 0);
  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: roundedPaise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(roundedPaise / 100);
}
