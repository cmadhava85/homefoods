/**
 * Business identity shown on policy pages. Set NEXT_PUBLIC_LEGAL_* at build time;
 * until all required values are present the pages show a setup banner (not live contact).
 */
const env = (key: string) => process.env[key]?.trim() ?? "";

function configured(key: string, fallbackLabel: string) {
  const v = env(key);
  return v || fallbackLabel;
}

export const legal = {
  entityName: configured("NEXT_PUBLIC_LEGAL_ENTITY_NAME", "HomeSamayal"),
  address: configured(
    "NEXT_PUBLIC_LEGAL_ADDRESS",
    "Chennai, Tamil Nadu (full registered address to be published)",
  ),
  supportEmail: configured("NEXT_PUBLIC_SUPPORT_EMAIL", ""),
  supportPhone: configured("NEXT_PUBLIC_SUPPORT_PHONE", ""),
  grievanceName: configured("NEXT_PUBLIC_GRIEVANCE_OFFICER_NAME", ""),
  grievanceEmail: configured("NEXT_PUBLIC_GRIEVANCE_OFFICER_EMAIL", ""),
  gstin: env("NEXT_PUBLIC_LEGAL_GSTIN"),
  effectiveDate: configured("NEXT_PUBLIC_LEGAL_EFFECTIVE_DATE", "To be confirmed"),
};

const REQUIRED = [
  "NEXT_PUBLIC_LEGAL_ENTITY_NAME",
  "NEXT_PUBLIC_LEGAL_ADDRESS",
  "NEXT_PUBLIC_SUPPORT_EMAIL",
  "NEXT_PUBLIC_SUPPORT_PHONE",
  "NEXT_PUBLIC_GRIEVANCE_OFFICER_NAME",
  "NEXT_PUBLIC_GRIEVANCE_OFFICER_EMAIL",
  "NEXT_PUBLIC_LEGAL_EFFECTIVE_DATE",
] as const;

export function legalDetailsMissing(): string[] {
  return REQUIRED.filter((k) => !env(k));
}

export function legalIsConfigured(): boolean {
  return legalDetailsMissing().length === 0;
}
