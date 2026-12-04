"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";

const POLL_MS = 60_000;

type Day = { lines?: Array<{ orderCount?: number }> };

/** Orders across the next week — a rise means new paid orders arrived. */
export function countUpcomingOrders(days: readonly Day[]): number {
  return days.reduce((n, d) => n + (d.lines ?? []).reduce((m, l) => m + (l.orderCount ?? 0), 0), 0);
}

function chime() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.6);
    osc.onended = () => void ctx.close();
  } catch {
    /* autoplay blocked — the banner still shows */
  }
}

/** Desk banner (+ soft chime, tab title) when new orders arrive while the desk is open. */
export function CookNewOrderAlert({ slug, onShow }: { slug: string; onShow: () => void }) {
  const { t } = useLocale();
  const baseline = useRef<number | null>(null);
  const [fresh, setFresh] = useState(0);

  const poll = useCallback(async () => {
    if (document.visibilityState === "hidden" && baseline.current != null) return;
    const r = await authFetch(`/cooks/${slug}/upcoming-orders?days=7`).catch(() => null);
    if (!r?.ok) return;
    const count = countUpcomingOrders(((await r.json()).days as Day[]) ?? []);
    if (baseline.current == null || count < baseline.current) {
      baseline.current = count;
      return;
    }
    if (count > baseline.current) {
      setFresh(count - baseline.current);
      chime();
    }
  }, [slug]);

  useEffect(() => {
    void poll();
    const id = window.setInterval(() => void poll(), POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [poll]);

  useEffect(() => {
    if (!fresh) return;
    const original = document.title;
    document.title = `(${fresh}) ${original}`;
    return () => {
      document.title = original;
    };
  }, [fresh]);

  if (!fresh) return null;
  return (
    <div className="cook-new-orders" role="status">
      <strong>{t("cook.newOrders", { n: fresh })}</strong>
      <button
        type="button"
        className="btn sm"
        onClick={() => {
          baseline.current = (baseline.current ?? 0) + fresh;
          setFresh(0);
          onShow();
        }}
      >
        {t("cook.newOrdersShow")}
      </button>
    </div>
  );
}
