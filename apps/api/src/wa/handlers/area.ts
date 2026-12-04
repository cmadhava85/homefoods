import { parseAreaCommand } from "@localmeals/adapters";
import { normalizeAreaName } from "@localmeals/domain";
import { nearestArea, searchAreas } from "../../services/areas.js";
import { updateCustomerProfile } from "../../services/profile.js";
import type { WaSession } from "../session.js";
import { handleBrowse } from "./browse.js";
import { handleOrderFlow } from "./orderFlow.js";

/**
 * Customer sets their search area by name or PIN ("Area Medavakkam", "600100",
 * "பகுதி நன்மங்கலம்", or any reply while the bot is waiting for an area).
 * On success the PIN is saved to the profile and the original request continues.
 */
export async function handleArea(s: WaSession): Promise<object> {
  const { db, from, text, wa, mobile, wt, replies, waSafe, getWaSession, clearWaSession, setWaSession } = s;
  return await waSafe("AREA", async () => {
    const pending = await getWaSession(db, mobile);
    const awaiting = pending?.step === "AWAIT_AREA";
    const resumeIntent = awaiting ? pending.payload.resumeIntent : undefined;
    const parsed = parseAreaCommand(text);
    const query = (parsed.matched ? parsed.query : text).trim();
    if (!query) return s.askForArea(resumeIntent ?? "MENU");

    const pin = query.match(/(?<!\d)\d{6}(?!\d)/)?.[0] ?? null;
    if (!pin && !s.flagOn("area_name_search_enabled")) return s.askForArea(resumeIntent ?? "MENU");
    const nameOnly = query.replace(/(?<!\d)\d{6}(?!\d)/, " ").replace(/\s+/g, " ").trim();
    const areas = await searchAreas(db, pin && !nameOnly ? pin : nameOnly || query, 10);

    let pick: { name: string | null; pinCode: string } | null = null;
    if (pin) {
      // A typed / tapped PIN is always accepted; use the matching name when we know it.
      const named = areas.find((a) => a.pinCode === pin && (!nameOnly || normalizeAreaName(a.name) === normalizeAreaName(nameOnly)));
      pick = { name: named?.name ?? (nameOnly || areas.find((a) => a.pinCode === pin)?.name || null), pinCode: pin };
    } else {
      const key = normalizeAreaName(query);
      const exact = areas.filter((a) => normalizeAreaName(a.name) === key);
      if (new Set(exact.map((a) => a.pinCode)).size === 1) pick = exact[0]!;
      else if (areas.length === 1) pick = areas[0]!;
    }

    if (!pick) {
      if (areas.length === 0) {
        if (!awaiting) await setWaSession(db, mobile, "AWAIT_AREA", { resumeIntent: "MENU" });
        await wa.send({ to: from, body: wt("wa.areaNotFound", { area: query }), buttons: ["Help"] });
        return { ok: true, intent: "AREA", found: 0, replies: replies() };
      }
      await wa.send({
        to: from,
        body: wt("wa.areaPick", { area: query }),
        list: {
          buttonText: wt("wa.listChooseArea"),
          sections: [{
            rows: areas.slice(0, 10).map((a) => ({
              id: `Area ${a.name} ${a.pinCode}`,
              title: a.name.slice(0, 24),
              description: [a.district, a.pinCode].filter(Boolean).join(" · ").slice(0, 72),
            })),
          }],
        },
      });
      return { ok: true, intent: "AREA", choices: areas.length, replies: replies() };
    }

    await s.ensureCustomerUser(db, mobile, { pinCode: pick.pinCode });
    await updateCustomerProfile(db, { mobile, pinCode: pick.pinCode });
    if (awaiting) await clearWaSession(db, mobile);
    await wa.send({
      to: from,
      body: wt("wa.areaSet", { area: pick.name ? `${pick.name} (${pick.pinCode})` : pick.pinCode }),
    });
    const resume = resumeIntent ?? "MENU";
    const next = { ...s, intent: resume as typeof s.intent, text: resume.toLowerCase() };
    return resume === "MENU" ? handleBrowse(next) : handleOrderFlow(next);
  });
}

/** "Share location" → nearest known area → save PIN → continue (default: kitchen menu). */
export async function handleSharedLocation(s: WaSession): Promise<object> {
  const { db, from, wa, mobile, wt, replies, waSafe, getWaSession, clearWaSession, setWaSession } = s;
  return await waSafe("LOCATION", async () => {
    const point = s.location!;
    if (!s.flagOn("location_search_enabled")) {
      const pending = await getWaSession(db, mobile);
      return s.askForArea(pending?.step === "AWAIT_AREA" ? pending.payload.resumeIntent : "MENU");
    }
    const area = await nearestArea(db, point);
    if (!area) {
      await setWaSession(db, mobile, "AWAIT_AREA", { resumeIntent: "MENU" });
      await wa.send({ to: from, body: wt("wa.locationOutside"), buttons: ["Help"] });
      return { ok: true, intent: "LOCATION", found: false, replies: replies() };
    }
    const pending = await getWaSession(db, mobile);
    const resumeIntent = pending?.step === "AWAIT_AREA" ? pending.payload.resumeIntent : undefined;
    await s.ensureCustomerUser(db, mobile, { pinCode: area.pinCode });
    await updateCustomerProfile(db, { mobile, pinCode: area.pinCode });
    if (pending?.step === "AWAIT_AREA") await clearWaSession(db, mobile);
    await wa.send({ to: from, body: wt("wa.areaSet", { area: `${area.name} (${area.pinCode})` }) });
    const resume = resumeIntent ?? "MENU";
    const next = { ...s, location: undefined, intent: resume as typeof s.intent, text: resume.toLowerCase() };
    return resume === "MENU" ? handleBrowse(next) : handleOrderFlow(next);
  });
}
