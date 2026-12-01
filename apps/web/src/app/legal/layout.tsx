"use client";

import Link from "next/link";
import { useLocale } from "@/components/LocaleProvider";
import { legal, legalDetailsMissing, legalIsConfigured } from "@/lib/legal";
import { legalNav, legalSetupBanner, type LegalLocale } from "@/lib/legalCopy";

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  const { locale } = useLocale();
  const lang: LegalLocale = locale === "ta" ? "ta" : "en";
  const missing = legalDetailsMissing();
  return (
    <main className="legal-page">
      <nav className="legal-nav" aria-label={lang === "ta" ? "கொள்கைகள்" : "Policies"}>
        {legalNav[lang].map(({ href, label }) => (
          <Link key={href} href={href}>
            {label}
          </Link>
        ))}
      </nav>
      {!legalIsConfigured() ? (
        <p className="legal-draft" role="note">
          {legalSetupBanner[lang](missing)}
        </p>
      ) : null}
      {children}
      <p className="muted">
        {lang === "ta" ? "அமல்: " : "Effective: "}
        {legal.effectiveDate}
      </p>
    </main>
  );
}
