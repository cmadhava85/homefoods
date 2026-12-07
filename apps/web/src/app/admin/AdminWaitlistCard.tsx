"use client";

import { useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";

/** Waitlist demand by area next to live kitchen supply — areas with 0 kitchens are where to recruit cooks. */
export function AdminWaitlistCard() {
  const { t } = useLocale();
  const [pins, setPins] = useState<Array<{
    pinCode: string;
    customers: number;
    kitchens: number;
    area: string | null;
  }> | null>(null);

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
                {p.area ? `${p.area} · ` : ""}
                {p.pinCode}
              </span>
              <span>
                {t("growth.adminWaitlistCount", { n: p.customers })} ·{" "}
                <span className={p.kitchens === 0 ? "err" : "muted"}>
                  {t("growth.adminWaitlistKitchens", { n: p.kitchens })}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
