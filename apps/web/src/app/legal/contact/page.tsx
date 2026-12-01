"use client";

import { LegalDoc } from "@/components/LegalDoc";
import { legalIsConfigured } from "@/lib/legal";
import { contactCopy } from "@/lib/legalCopy";

export default function ContactPage() {
  const ready = legalIsConfigured();
  return <LegalDoc render={(locale) => contactCopy[locale](ready)} />;
}
