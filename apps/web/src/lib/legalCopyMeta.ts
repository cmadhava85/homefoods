export type LegalLocale = "en" | "ta";

export const legalNav: Record<LegalLocale, Array<{ href: string; label: string }>> = {
  en: [
    { href: "/legal/terms", label: "Terms" },
    { href: "/legal/cook-terms", label: "Cook terms" },
    { href: "/legal/privacy", label: "Privacy" },
    { href: "/legal/refunds", label: "Cancellation & refunds" },
    { href: "/legal/delivery", label: "Delivery" },
    { href: "/legal/contact", label: "Contact & grievances" },
  ],
  ta: [
    { href: "/legal/terms", label: "விதிமுறைகள்" },
    { href: "/legal/cook-terms", label: "சமையலர் விதிமுறைகள்" },
    { href: "/legal/privacy", label: "தனியுரிமை" },
    { href: "/legal/refunds", label: "ரத்து & பணத்திருப்பம்" },
    { href: "/legal/delivery", label: "விநியோகம்" },
    { href: "/legal/contact", label: "தொடர்பு & குறை தீர்ப்பு" },
  ],
};

export const legalSetupBanner: Record<LegalLocale, (missing: string[]) => string> = {
  en: (missing) =>
    `Support and company registration details are not fully published yet${
      missing.length ? ` (missing: ${missing.join(", ")})` : ""
    }. Policies describe how HomeSamayal operates; contact channels go live when those values are set at deploy time.`,
  ta: (missing) =>
    `ஆதரவு மற்றும் நிறுவனப் பதிவு விவரங்கள் இன்னும் முழுமையாக வெளியிடப்படவில்லை${
      missing.length ? ` (விடுபட்டவை: ${missing.join(", ")})` : ""
    }. கொள்கைகள் HomeSamayal எவ்வாறு இயங்குகிறது என்பதை விவரிக்கின்றன; அந்த மதிப்புகள் அமைக்கப்பட்ட பிறகு தொடர்பு வழிகள் செயல்படும்.`,
};
