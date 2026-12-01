/** Plates the kitchen still has to cook, grouped by dish for one service day. */
export type PrepLine = {
  itemName: string;
  plates: number;
  lessSpicy: number;
  /** Plates whose cancel request is waiting for the cook's decision. */
  cancelPending: number;
};

const TO_COOK = new Set(["PAID", "COOKING"]);

export function prepTotals(
  orders: ReadonlyArray<{ itemName: string; qty: number; spice: string; status: string }>,
): PrepLine[] {
  const byDish = new Map<string, PrepLine>();
  for (const o of orders) {
    const toCook = TO_COOK.has(o.status);
    const cancelAsk = o.status === "CANCEL_REQUESTED";
    if (!toCook && !cancelAsk) continue;
    const line = byDish.get(o.itemName) ?? {
      itemName: o.itemName,
      plates: 0,
      lessSpicy: 0,
      cancelPending: 0,
    };
    if (cancelAsk) {
      line.cancelPending += o.qty;
    } else {
      line.plates += o.qty;
      if (o.spice === "LESS") line.lessSpicy += o.qty;
    }
    byDish.set(o.itemName, line);
  }
  return [...byDish.values()].sort(
    (a, b) => b.plates - a.plates || a.itemName.localeCompare(b.itemName),
  );
}
