"use client";

import { useEffect, useState } from "react";
import { formatServiceAreas, SERVICE_AREAS_INPUT_MAX, type ServiceArea } from "@localmeals/domain";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { readDevicePosition } from "@/lib/geolocation";
import { flagOn, useFeatureFlags } from "@/lib/features";

type CookLocation = {
  pinCode: string;
  areaName: string | null;
  hasLocation: boolean;
  serviceAreas: ServiceArea[];
};

/** Kitchen GPS, area name and served areas so customers nearby / in those areas find this kitchen. */
export function CookLocationCard({ slug }: { slug: string }) {
  const { t } = useLocale();
  const [loc, setLoc] = useState<CookLocation | null>(null);
  const [areaName, setAreaName] = useState("");
  const [serviceAreas, setServiceAreas] = useState("");
  const servedAreasOn = flagOn(useFeatureFlags(), "cook_service_areas_enabled");
  const [busy, setBusy] = useState<"areas" | "gps" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  function apply(json: CookLocation) {
    setLoc(json);
    setAreaName(json.areaName ?? "");
    setServiceAreas(formatServiceAreas(json.serviceAreas ?? []));
  }

  useEffect(() => {
    let cancelled = false;
    authFetch(`/cooks/${slug}/location`)
      .then(async (r) => {
        if (r.ok && !cancelled) apply((await r.json()) as CookLocation);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [slug]);

  async function save(kind: "areas" | "gps") {
    setBusy(kind);
    setErr(null);
    setMsg(null);
    try {
      const body: Record<string, unknown> = {
        areaName: areaName.trim() || null,
        ...(servedAreasOn ? { serviceAreas: serviceAreas.trim() } : {}),
      };
      if (kind === "gps") {
        const at = await readDevicePosition({ enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 }).catch(
          (e: Error) => {
            throw new Error(e.message === "denied" ? t("onboard.locationDenied") : t("onboard.locationUnavailable"));
          },
        );
        body.lat = at.lat;
        body.lng = at.lng;
      }
      const res = await authFetch(`/cooks/${slug}/location`, { method: "PUT", body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      apply(json as CookLocation);
      setMsg(kind === "gps" ? t("cook.locationSaved") : t("cook.areasSaved"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="card cook-settings-card">
      <div className="cook-setting-copy" style={{ marginBottom: "0.75rem" }}>
        <strong>{t("cook.locationTitle")}</strong>
        <span className="muted">{t("cook.locationHelp")}</span>
        {loc ? (
          <span className={loc.hasLocation ? "ok" : "err"}>
            {loc.hasLocation ? t("cook.locationOnFile") : t("cook.locationMissing")}
          </span>
        ) : null}
      </div>
      <div className="cook-identity-fields">
        <label>
          <span className="muted">{t("onboard.areaName")}</span>
          <input
            value={areaName}
            maxLength={80}
            onChange={(e) => setAreaName(e.target.value)}
            placeholder={t("onboard.areaNamePlaceholder")}
          />
        </label>
        {servedAreasOn ? (
        <label>
          <span className="muted">{t("onboard.serviceAreas")}</span>
          <textarea
            value={serviceAreas}
            rows={2}
            maxLength={SERVICE_AREAS_INPUT_MAX}
            onChange={(e) => setServiceAreas(e.target.value)}
            placeholder={t("onboard.serviceAreasPlaceholder")}
          />
          <span className="muted">{t("onboard.serviceAreasHelp")}</span>
        </label>
        ) : null}
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void save("areas")}>
            {busy === "areas" ? "…" : t("cook.areasSave")}
          </button>
          <button
            type="button"
            className="btn sm secondary"
            disabled={busy !== null}
            onClick={() => void save("gps")}
          >
            {busy === "gps" ? t("onboard.locating") : t("cook.locationSave")}
          </button>
        </div>
      </div>
      {err ? <p className="err">{err}</p> : null}
      {msg ? <p className="ok">{msg}</p> : null}
    </div>
  );
}
