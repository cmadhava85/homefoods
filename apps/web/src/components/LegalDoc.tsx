"use client";

import type { ReactNode } from "react";
import { useLocale } from "@/components/LocaleProvider";
import type { LegalLocale } from "@/lib/legalCopy";

export function LegalDoc({
  render,
}: {
  render: (locale: LegalLocale, ready: boolean) => ReactNode;
}) {
  const { locale } = useLocale();
  const lang: LegalLocale = locale === "ta" ? "ta" : "en";
  // Contact page passes readiness; others ignore the second arg.
  return <>{render(lang, true)}</>;
}
