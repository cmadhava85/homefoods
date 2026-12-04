"use client";

import { useEffect, useRef, useState } from "react";
import { normalizeAreaName } from "@localmeals/domain";
import { apiFetch } from "@/lib/http";
import { useLocale } from "@/components/LocaleProvider";
import { flagOn, useFeatureFlags } from "@/lib/features";

type Area = { name: string; pinCode: string; district: string | null };

/**
 * PIN field that also accepts an area name (English or Tamil). Typing a name shows matching
 * areas; picking one fills the PIN. `value` / `onChange` always carry what goes to the API.
 */
export function AreaPinInput({
  id,
  value,
  onChange,
  invalid,
  describedBy,
  disabled,
  onPickArea,
}: {
  id?: string;
  value: string;
  onChange: (pinOrDraft: string) => void;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
  onPickArea?: (name: string) => void;
}) {
  const { t } = useLocale();
  // Admin → Features "Search by area name": off = a plain 6-digit PIN field.
  const byName = flagOn(useFeatureFlags(), "area_name_search_enabled");
  const [draft, setDraft] = useState(value);
  const [picked, setPicked] = useState<Area | null>(null);
  const [suggestions, setSuggestions] = useState<Area[]>([]);
  const emitted = useRef(value);
  const seq = useRef(0);

  // Parent changed the PIN (prefill, GPS) — show it.
  useEffect(() => {
    if (value === emitted.current) return;
    emitted.current = value;
    setDraft(value);
    setPicked(null);
  }, [value]);

  const text = draft.trim();
  const isName = byName && /\D/.test(text) && normalizeAreaName(text).length >= 2 && text !== picked?.name;
  useEffect(() => {
    const mine = ++seq.current;
    if (!isName) {
      setSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      apiFetch(`/areas?q=${encodeURIComponent(text)}`)
        .then(async (r) => (r.ok ? (((await r.json()).areas as Area[]) ?? []) : []))
        .then((areas) => {
          if (mine === seq.current) setSuggestions(areas.slice(0, 6));
        })
        .catch(() => undefined);
    }, 250);
    return () => clearTimeout(timer);
  }, [text, isName]);

  function emit(next: string) {
    emitted.current = next;
    onChange(next);
  }

  function pick(a: Area) {
    setPicked(a);
    setDraft(a.name);
    setSuggestions([]);
    emit(a.pinCode);
    onPickArea?.(a.name);
  }

  return (
    <span className="area-pin-input">
      <input
        id={id}
        type="text"
        value={draft}
        maxLength={byName ? 60 : 6}
        inputMode={byName ? "text" : "numeric"}
        autoComplete={byName ? "off" : "postal-code"}
        placeholder={t(byName ? "address.pinOrArea" : "discover.pinPlaceholderShort")}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        disabled={disabled}
        onChange={(e) => {
          setDraft(e.target.value);
          setPicked(null);
          emit(e.target.value.trim());
        }}
      />
      {picked ? <span className="muted area-pin-picked">PIN {picked.pinCode}</span> : null}
      {suggestions.length > 0 ? (
        <span className="area-pin-suggestions" role="listbox" aria-label={t("discover.areaSuggestions")}>
          {suggestions.map((a) => (
            <button
              key={`${a.name}|${a.pinCode}`}
              type="button"
              role="option"
              aria-selected={false}
              className="area-pin-chip"
              onClick={() => pick(a)}
            >
              {t("discover.areaWithPin", {
                area: a.district && a.district !== a.name ? `${a.name}, ${a.district}` : a.name,
                pin: a.pinCode,
              })}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

/** Nearest area's PIN for a device position, or null. */
export async function pinNear(lat: number, lng: number): Promise<string | null> {
  const r = await apiFetch(`/areas/nearest?lat=${lat.toFixed(3)}&lng=${lng.toFixed(3)}`).catch(() => null);
  if (!r?.ok) return null;
  const area = (await r.json()).area as { pinCode?: string } | null;
  return area?.pinCode ?? null;
}
