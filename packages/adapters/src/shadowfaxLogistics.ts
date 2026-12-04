/**
 * Native Shadowfax Hyperlocal Marketplace logistics client.
 * Docs: https://developer.shadowfax.in/docs/hyperlocal/marketplace/quickstart
 *
 * Env: LOGISTICS_PROVIDER=shadowfax + SHADOWFAX_CLIENT_CODE +
 *   (SHADOWFAX_API_TOKEN | SHADOWFAX_CLIENT_ID+SHADOWFAX_CLIENT_SECRET).
 * Keep Admin → Features → partner_delivery_enabled OFF until a pilot kitchen is ready.
 */

import type {
  LogisticsProvider,
  PartnerShipmentInput,
  PartnerShipmentResult,
  PartnerShipmentStatus,
} from "./logistics.js";

/** Local map so this module does not import runtime helpers from logistics.ts (cycle). */
function mapSfxStatus(raw: unknown): PartnerShipmentStatus | null {
  if (raw == null) return null;
  const s = String(raw).trim().toUpperCase().replace(/[\s-]+/g, "_");
  const aliases: Record<string, PartnerShipmentStatus> = {
    CREATED: "CREATED",
    ACCEPTED: "CREATED",
    NEW: "CREATED",
    PENDING: "CREATED",
    ALLOTTED: "ASSIGNED",
    ASSIGNED: "ASSIGNED",
    RIDER_ASSIGNED: "ASSIGNED",
    ARRIVED: "ASSIGNED",
    PICKED_UP: "PICKED_UP",
    DISPATCHED: "PICKED_UP",
    OUT_FOR_DELIVERY: "PICKED_UP",
    OFD: "PICKED_UP",
    ARRIVED_CUSTOMER_DOORSTEP: "PICKED_UP",
    DELIVERED: "DELIVERED",
    COMPLETED: "DELIVERED",
    FAILED: "FAILED",
    CANCELLED: "FAILED",
    CANCELED: "FAILED",
    CANCELLED_BY_CUSTOMER: "FAILED",
    RETURNED_TO_SELLER: "FAILED",
    RTO: "FAILED",
  };
  return aliases[s] ?? null;
}

const STAGING_BASE = "https://hlbackend.staging.shadowfax.in";
const PROD_BASE = "https://api.shadowfax.in";

export type ShadowfaxLogisticsConfig = {
  clientCode: string;
  /** Token auth — `Authorization: Token …` */
  apiToken?: string;
  /** OAuth client credentials (alternative to apiToken). */
  clientId?: string;
  clientSecret?: string;
  baseUrl?: string;
  defaultCity?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

function indian10(mobile: string): string {
  const d = mobile.replace(/\D/g, "");
  if (d.length >= 12 && d.startsWith("91")) return d.slice(-10);
  if (d.length === 10) return d;
  return d.slice(-10);
}

function rupeesFromPaise(paise: number | null | undefined): number {
  if (paise == null || !Number.isFinite(paise) || paise <= 0) return 1;
  return Math.max(1, Math.round(paise / 100));
}

function num(v: string | number | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function pickStr(...vals: unknown[]): string | null {
  for (const v of vals) {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

export class ShadowfaxLogisticsProvider implements LogisticsProvider {
  readonly name = "shadowfax";
  private readonly clientCode: string;
  private readonly apiToken?: string;
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  private readonly baseUrl: string;
  private readonly defaultCity: string;
  private readonly timeoutMs: number;
  private readonly doFetch: typeof fetch;
  private oauth: { token: string; expiresAt: number } | null = null;

  constructor(config: ShadowfaxLogisticsConfig) {
    this.clientCode = config.clientCode.trim();
    if (!this.clientCode || this.clientCode === "REPLACE_ME") {
      throw new Error("SHADOWFAX_CLIENT_CODE is required and must be populated");
    }
    this.apiToken = config.apiToken?.trim() || undefined;
    this.clientId = config.clientId?.trim() || undefined;
    this.clientSecret = config.clientSecret?.trim() || undefined;
    if (this.apiToken === "REPLACE_ME" || this.clientId === "REPLACE_ME" || this.clientSecret === "REPLACE_ME") {
      throw new Error("Shadowfax credentials must be populated, not placeholder values");
    }
    if (!this.apiToken && !(this.clientId && this.clientSecret)) {
      throw new Error(
        "Shadowfax needs SHADOWFAX_API_TOKEN or SHADOWFAX_CLIENT_ID + SHADOWFAX_CLIENT_SECRET",
      );
    }
    this.baseUrl = (config.baseUrl ?? STAGING_BASE).replace(/\/$/, "");
    this.defaultCity = (config.defaultCity ?? "Chennai").trim() || "Chennai";
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.doFetch = config.fetchImpl ?? fetch;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): ShadowfaxLogisticsProvider {
    const nodeEnv = env.NODE_ENV ?? "development";
    const base =
      env.SHADOWFAX_BASE_URL?.trim() ||
      (nodeEnv === "production" ? PROD_BASE : STAGING_BASE);
    return new ShadowfaxLogisticsProvider({
      clientCode: env.SHADOWFAX_CLIENT_CODE?.trim() || "",
      apiToken: env.SHADOWFAX_API_TOKEN?.trim() || env.LOGISTICS_API_KEY?.trim(),
      clientId: env.SHADOWFAX_CLIENT_ID?.trim(),
      clientSecret: env.SHADOWFAX_CLIENT_SECRET?.trim(),
      baseUrl: base,
      defaultCity: env.SHADOWFAX_DEFAULT_CITY?.trim() || "Chennai",
      timeoutMs: Number(env.SHADOWFAX_TIMEOUT_MS ?? env.LOGISTICS_API_TIMEOUT_MS ?? 15_000) || 15_000,
    });
  }

  private async authHeader(): Promise<string> {
    if (this.apiToken) return `Token ${this.apiToken}`;
    if (this.oauth && this.oauth.expiresAt - 60_000 > Date.now()) {
      return `Bearer ${this.oauth.token}`;
    }
    const body = new URLSearchParams({
      client_id: this.clientId!,
      client_secret: this.clientSecret!,
      grant_type: "client_credentials",
    });
    const res = await this.requestRaw("POST", "/oauth/token/", body.toString(), {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    });
    const token =
      pickStr(res.access_token, res.accessToken) ||
      (res.data && typeof res.data === "object"
        ? pickStr((res.data as Record<string, unknown>).access_token)
        : null);
    if (!token) throw new Error("Shadowfax OAuth response missing access_token");
    const expiresIn = Number(res.expires_in ?? 86_400) || 86_400;
    this.oauth = { token, expiresAt: Date.now() + expiresIn * 1000 };
    return `Bearer ${token}`;
  }

  private async requestRaw(
    method: string,
    path: string,
    body: string | undefined,
    headers: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await this.doFetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let json: Record<string, unknown> = {};
      if (text) {
        try {
          json = JSON.parse(text) as Record<string, unknown>;
        } catch {
          throw new Error(`Shadowfax ${method} ${path} returned non-JSON (${res.status})`);
        }
      }
      if (!res.ok) {
        const msg =
          pickStr(json.error, json.message, json.detail) ||
          (json.errors ? JSON.stringify(json.errors) : null) ||
          `HTTP ${res.status}`;
        throw new Error(`Shadowfax ${method} ${path} failed: ${msg}`);
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const auth = await this.authHeader();
    return this.requestRaw(
      method,
      path,
      body === undefined ? undefined : JSON.stringify(body),
      {
        Authorization: auth,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
    );
  }

  private parseOrderResult(
    json: Record<string, unknown>,
    requireStatus = false,
  ): PartnerShipmentResult {
    const data =
      json.data && typeof json.data === "object"
        ? (json.data as Record<string, unknown>)
        : json;
    const id =
      pickStr(
        data.sfx_order_id,
        data.sfxOrderId,
        data.order_id,
        data.id,
        json.sfx_order_id,
      ) || null;
    if (!id) throw new Error("Shadowfax response missing sfx_order_id");

    const statusRaw =
      data.order_status ?? data.status ?? data.orderStatus ?? json.order_status ?? json.status;
    const mappedStatus = mapSfxStatus(statusRaw);
    if ((requireStatus && !mappedStatus) || (statusRaw != null && !mappedStatus)) {
      throw new Error(`Shadowfax response has an unrecognized status: ${String(statusRaw)}`);
    }
    const status: PartnerShipmentStatus = mappedStatus ?? "CREATED";

    const trackingUrl =
      pickStr(data.track_url, data.trackUrl, data.track, data.tracking_url, json.track_url) ||
      null;

    return { partnerShipmentId: id, trackingUrl, status, raw: json };
  }

  private requireCoords(input: PartnerShipmentInput) {
    const pickupLat = num(input.pickupLat);
    const pickupLng = num(input.pickupLng);
    const dropLat = num(input.dropLat);
    const dropLng = num(input.dropLng);
    if (pickupLat == null || pickupLng == null || dropLat == null || dropLng == null) {
      throw new Error(
        "Shadowfax requires kitchen and delivery lat/lng — set coords on the cook profile and customer address",
      );
    }
    return { pickupLat, pickupLng, dropLat, dropLng };
  }

  private async checkServiceability(
    input: PartnerShipmentInput,
    stage: "pre_order" | "post_order",
  ): Promise<{ deliveryPaise: number }> {
    const { pickupLat, pickupLng, dropLat, dropLng } = this.requireCoords(input);
    const orderValue = rupeesFromPaise(input.foodPaise);
    const json = await this.request("PUT", "/api/v1/order-serviceability/", {
      pickup_latitude: String(pickupLat),
      pickup_longitude: String(pickupLng),
      drop_latitude: String(dropLat),
      drop_longitude: String(dropLng),
      paid: stage === "post_order" ? "true" : "false",
      order_value: orderValue,
      ...(stage === "post_order" ? { COID: input.orderPublicId } : {}),
      stage_of_check: stage,
    });
    const data =
      json.data && typeof json.data === "object"
        ? (json.data as Record<string, unknown>)
        : json;
    const ok = data.serviceable === true || data.serviceability === true;
    if (data.serviceable === false || data.serviceability === false || !ok) {
      const reason = pickStr(data.reason, data.message) || "area not serviceable";
      throw new Error(`Shadowfax not serviceable: ${reason}`);
    }
    const rawDeliveryCost = data.delivery_cost ?? data.deliveryCost;
    const deliveryCost =
      typeof rawDeliveryCost === "number" || typeof rawDeliveryCost === "string"
        ? num(rawDeliveryCost)
        : null;
    if (deliveryCost == null || deliveryCost < 0) {
      throw new Error("Shadowfax serviceability response missing a valid delivery_cost");
    }
    return { deliveryPaise: Math.round(deliveryCost * 100) };
  }

  async getDeliveryQuote(input: PartnerShipmentInput): Promise<{ deliveryPaise: number }> {
    return this.checkServiceability(input, "pre_order");
  }

  async createShipment(input: PartnerShipmentInput): Promise<PartnerShipmentResult> {
    const coords = this.requireCoords(input);
    await this.checkServiceability(input, "post_order");

    const orderValue = rupeesFromPaise(input.foodPaise);
    const itemPrice = rupeesFromPaise(input.itemPricePaise ?? input.foodPaise);
    const qty = Math.max(1, Number(input.itemQty ?? 1) || 1);
    const itemName = (input.itemName ?? input.notes ?? "Meal").trim().slice(0, 100) || "Meal";
    const city = (input.pickupCity ?? input.dropCity ?? this.defaultCity).trim() || this.defaultCity;
    const pickupName = (input.pickupName ?? "Kitchen").trim().slice(0, 100);
    const dropName = (input.dropName ?? "Customer").trim().slice(0, 100);

    const payload = {
      client_code: this.clientCode,
      order_details: {
        order_value: orderValue,
        paid: "true",
        client_order_id: input.orderPublicId,
        ...(input.notes
          ? {
              delivery_instruction: {
                drop_instruction_text: input.notes.slice(0, 250),
              },
            }
          : {}),
      },
      pickup_details: {
        city,
        name: pickupName,
        address: input.pickupAddress,
        latitude: coords.pickupLat,
        longitude: coords.pickupLng,
        contact_number: indian10(input.cookMobile),
      },
      drop_details: {
        city: (input.dropCity ?? city).trim() || city,
        name: dropName,
        address: input.dropAddress,
        latitude: coords.dropLat,
        longitude: coords.dropLng,
        contact_number: indian10(input.customerMobile),
      },
      order_items: [
        {
          id: input.orderPublicId.slice(0, 40),
          name: itemName,
          price: itemPrice,
          quantity: qty,
        },
      ],
    };

    const json = await this.request("POST", "/api/v2/orders/", payload);
    return this.parseOrderResult(json);
  }

  async getShipment(partnerShipmentId: string): Promise<PartnerShipmentResult> {
    const json = await this.request(
      "GET",
      `/api/v2/orders/${encodeURIComponent(partnerShipmentId)}/status/`,
    );
    return this.parseOrderResult(json, true);
  }

  async cancelShipment(partnerShipmentId: string): Promise<void> {
    await this.request("PUT", `/api/v2/orders/${encodeURIComponent(partnerShipmentId)}/cancel/`, {
      reason: "Cancelled by platform",
      user: "Seller",
    });
  }
}
