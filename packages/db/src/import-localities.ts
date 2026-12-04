/**
 * Load the India Post pincode directory into `localities`.
 *
 *   # from data.gov.in API (free key: https://data.gov.in → My Account → API key)
 *   DATA_GOV_IN_API_KEY=… npm run import:localities -w @localmeals/db
 *   # or from the downloaded "All India Pincode Directory" CSV
 *   npm run import:localities -w @localmeals/db -- --csv ~/Downloads/pincode.csv
 *
 * Options: --state "TAMIL NADU" (default) | --state ALL
 * Safe to re-run: upserts India Post / seed rows, never overwrites cook-added areas.
 */
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { buildLocalityRows, type PostOfficeRecord } from "@localmeals/domain";
import { createDb } from "./client.js";
import { localities } from "./schema.js";

const RESOURCE_ID = "5c2f62fe-5afa-4119-a499-fec9d604d5bd";
const PAGE = 1000;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

function pick(rec: Record<string, string>, ...keys: string[]): string {
  for (const k of keys) {
    const v = rec[k];
    if (v != null && v !== "") return v;
  }
  return "";
}

function toRecord(rec: Record<string, string>): PostOfficeRecord {
  return {
    officeName: pick(rec, "officename", "office_name", "office name"),
    pinCode: pick(rec, "pincode", "pin_code", "pin code"),
    district: pick(rec, "district", "districtname", "district_name"),
    state: pick(rec, "statename", "state_name", "state"),
    lat: pick(rec, "latitude", "lat"),
    lng: pick(rec, "longitude", "long", "lng"),
  };
}

function lowerKeys(o: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k.trim().toLowerCase(), String(v ?? "")]));
}

function fromCsv(path: string): PostOfficeRecord[] {
  const [header, ...rows] = parseCsv(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  if (!header) throw new Error(`Empty CSV: ${path}`);
  const keys = header.map((h) => h.trim().toLowerCase());
  return rows.map((r) => toRecord(Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""]))));
}

async function fromApi(apiKey: string, state: string | null): Promise<PostOfficeRecord[]> {
  const out: PostOfficeRecord[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const url = new URL(`https://api.data.gov.in/resource/${RESOURCE_ID}`);
    url.searchParams.set("api-key", apiKey);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", String(PAGE));
    url.searchParams.set("offset", String(offset));
    if (state) url.searchParams.set("filters[statename]", state);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`data.gov.in ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = (await res.json()) as { records?: Record<string, unknown>[]; total?: number };
    const recs = json.records ?? [];
    out.push(...recs.map((r) => toRecord(lowerKeys(r))));
    console.log(`fetched ${out.length}${json.total ? ` / ${json.total}` : ""}`);
    if (recs.length < PAGE) break;
  }
  return out;
}

async function main() {
  const stateArg = (arg("state") ?? "TAMIL NADU").trim();
  const state = stateArg.toUpperCase() === "ALL" ? null : stateArg.toUpperCase();
  const csv = arg("csv");
  const apiKey = process.env.DATA_GOV_IN_API_KEY?.trim();
  if (!csv && !apiKey) {
    throw new Error("Pass --csv <file> or set DATA_GOV_IN_API_KEY");
  }

  let records = csv ? fromCsv(csv) : await fromApi(apiKey!, state);
  if (csv && state) records = records.filter((r) => (r.state ?? "").trim().toUpperCase() === state);
  const rows = buildLocalityRows(records);
  const withCoords = rows.filter((r) => r.lat != null).length;
  console.log(`${records.length} offices → ${rows.length} areas (${withCoords} with coordinates)`);
  if (rows.length === 0) throw new Error("No rows to import — check --state / CSV headers");

  const db = createDb();
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500).map((r) => ({
      ...r,
      lat: r.lat?.toFixed(7) ?? null,
      lng: r.lng?.toFixed(7) ?? null,
      source: "INDIA_POST",
    }));
    await db
      .insert(localities)
      .values(batch)
      .onConflictDoUpdate({
        target: [localities.nameKey, localities.pinCode],
        set: {
          name: sql`excluded.name`,
          district: sql`excluded.district`,
          state: sql`excluded.state`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          source: sql`excluded.source`,
          updatedAt: sql`now()`,
        },
        setWhere: sql`${localities.source} IN ('INDIA_POST', 'SEED')`,
      });
  }
  console.log("Import complete");
  process.exit(0);
}

if (/import-localities\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
