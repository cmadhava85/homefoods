"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";

type Stuck = {
  id: number;
  eventName: string;
  attempts: number;
  lastError: string | null;
  publicId: string | null;
  ageMinutes: number;
};

type AuditEntry = {
  id: number;
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  reason: string | null;
  payload: string | null;
  createdAt: string;
};

/** Ops: notifications that failed / are stuck (with retry) and the admin action log. */
export function AdminActivityPanel() {
  const { t } = useLocale();
  const [stuck, setStuck] = useState<Stuck[]>([]);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [filter, setFilter] = useState({ entityType: "", entityId: "", actor: "" });
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const loadStuck = useCallback(() => {
    authFetch("/admin/outbox?staleMinutes=10")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error ?? t("error.generic"));
        setStuck(json.items as Stuck[]);
      })
      .catch((e) => setErr((e as Error).message));
  }, [t]);

  const loadAudit = useCallback(
    (beforeId?: number) => {
      const qs = new URLSearchParams({ limit: "50" });
      for (const [k, v] of Object.entries(filter)) if (v.trim()) qs.set(k, v.trim());
      if (beforeId) qs.set("beforeId", String(beforeId));
      authFetch(`/admin/audit?${qs}`)
        .then(async (r) => {
          const json = await r.json();
          if (!r.ok) throw new Error(json.error ?? t("error.generic"));
          setEntries((prev) => (beforeId ? [...prev, ...json.entries] : json.entries));
          setNext(json.nextBeforeId ?? null);
        })
        .catch((e) => setErr((e as Error).message));
    },
    [filter, t],
  );

  useEffect(() => {
    loadStuck();
    loadAudit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function retry(id: number) {
    setErr(null);
    setMsg(null);
    try {
      const res = await authFetch(`/admin/outbox/${id}/retry`, { method: "POST", body: "{}" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      setMsg(t("admin.retryQueued", { id }));
      loadStuck();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <section>
      {err ? <p className="err">{err}</p> : null}
      {msg ? <p className="ok">{msg}</p> : null}

      <div className="card">
        <div className="row">
          <strong>{t("admin.stuckTitle")}</strong>
          <button className="btn sm secondary" type="button" onClick={loadStuck}>
            {t("admin.refresh")}
          </button>
        </div>
        {stuck.length === 0 ? (
          <p className="muted">{t("admin.stuckNone")}</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0 }}>
            {stuck.map((s) => (
              <li key={s.id} style={{ marginBottom: "0.6rem" }}>
                <strong>
                  #{s.id} · {s.eventName}
                  {s.publicId ? ` · ${s.publicId}` : ""}
                </strong>
                <p className="muted" style={{ margin: "0.2rem 0" }}>
                  {t("admin.stuckMeta", { attempts: s.attempts, minutes: s.ageMinutes })}
                  {s.lastError ? ` · ${s.lastError}` : ""}
                </p>
                <button className="btn sm" type="button" onClick={() => void retry(s.id)}>
                  {t("admin.retry")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card" style={{ marginTop: "0.75rem" }}>
        <strong>{t("admin.auditTitle")}</strong>
        <form
          className="row"
          style={{ gap: "0.5rem", flexWrap: "wrap", margin: "0.5rem 0" }}
          onSubmit={(e) => {
            e.preventDefault();
            loadAudit();
          }}
        >
          <select value={filter.entityType} onChange={(e) => setFilter({ ...filter, entityType: e.target.value })}>
            <option value="">{t("admin.auditAllTypes")}</option>
            {["cook", "order", "settlement", "ticket", "feature", "pricing", "outbox"].map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
          <input
            placeholder={t("admin.auditEntityId")}
            value={filter.entityId}
            onChange={(e) => setFilter({ ...filter, entityId: e.target.value })}
          />
          <input
            placeholder={t("admin.auditActor")}
            value={filter.actor}
            onChange={(e) => setFilter({ ...filter, actor: e.target.value })}
          />
          <button className="btn sm" type="submit">
            {t("admin.searchRun")}
          </button>
        </form>
        <ul style={{ listStyle: "none", padding: 0 }}>
          {entries.map((e) => (
            <li key={e.id} style={{ marginBottom: "0.55rem" }}>
              <strong>
                {e.action} · {e.entityType} {e.entityId}
              </strong>
              <p className="muted" style={{ margin: "0.2rem 0" }}>
                {new Date(e.createdAt).toLocaleString()} · {e.actor}
                {e.reason ? ` · ${e.reason}` : ""}
              </p>
              {e.payload ? (
                <details>
                  <summary className="muted">{t("admin.auditDetails")}</summary>
                  <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.8rem" }}>{e.payload}</pre>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
        {next ? (
          <button className="btn sm secondary" type="button" onClick={() => loadAudit(next)}>
            {t("admin.loadOlder")}
          </button>
        ) : null}
      </div>
    </section>
  );
}
