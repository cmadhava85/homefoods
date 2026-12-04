/** Deep-link into a kitchen week view (optionally for “order another day”). */
export function kitchenOrderHref(opts: {
  slug: string;
  mealType?: string | null;
  /** Prior order’s service date — UI jumps to the next free day after this. */
  afterServiceDate?: string | null;
  again?: boolean;
  /** Failed / expired payment: reopen this date with the same dish in the cart. */
  retry?: RetryLine;
}): string {
  const q = new URLSearchParams();
  const meal = (opts.mealType ?? "").trim().toUpperCase();
  if (meal === "BREAKFAST" || meal === "LUNCH" || meal === "DINNER") {
    q.set("meal", meal.toLowerCase());
  }
  if (opts.afterServiceDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.afterServiceDate)) {
    q.set("after", opts.afterServiceDate);
  }
  if (opts.again) q.set("again", "1");
  if (opts.retry) {
    q.set("date", opts.retry.serviceDate);
    q.set("retry", `${opts.retry.menuItemId}:${opts.retry.qty}:${opts.retry.spice === "LESS" ? "L" : "N"}`);
  }
  const qs = q.toString();
  return qs ? `/kitchen/${opts.slug}?${qs}` : `/kitchen/${opts.slug}`;
}

export type RetryLine = { menuItemId: number; serviceDate: string; qty: number; spice: "NORMAL" | "LESS" };

/** Read `?date=…&retry=id:qty:N|L` back; null when anything looks wrong. */
export function parseRetryParams(date: string | null, retry: string | null): RetryLine | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const m = retry?.match(/^(\d{1,9}):(\d{1,2}):([NL])$/);
  if (!m) return null;
  const qty = Number(m[2]);
  if (qty < 1 || qty > 50) return null;
  return { menuItemId: Number(m[1]), serviceDate: date, qty, spice: m[3] === "L" ? "LESS" : "NORMAL" };
}
