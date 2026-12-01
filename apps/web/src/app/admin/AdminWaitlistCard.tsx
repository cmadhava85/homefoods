"use client";

import { useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";

/** Service-area waitlist demand by area (customers who asked to be told when delivery starts). */
export function AdminWaitlistCard() {
  const { t } = useLocale();
  const [pins, setPins] = useState<Array<{ pinCode: string; customers: number }> | null>(null);

  useEffect(() => {
    authFetch("/admin/area-waitlist")
      .then(async (r) => (r.ok ? setPins(((await r.json()).pins as typeof pins) ?? []) : setPins([])))
      .catch(() => setPins([]));
  }, []);

  return (
    <div className="card">
      <strong>{t("growth.adminWaitlistTitle")}</strong>
      {pins === null ? <p className="muted">{t("common.loading")}</p> : null}
      {pins?.length === 0 ? <p className="muted">{t("growth.adminWaitlistEmpty")}</p> : null}
      {pins && pins.length > 0 ? (
        <ul className="growth-cart-lines">
          {pins.map((p) => (
            <li key={p.pinCode}>
              <span>
                {t("address.pin")} {p.pinCode}
              </span>
              <span>{t("growth.adminWaitlistCount", { n: p.customers })}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
