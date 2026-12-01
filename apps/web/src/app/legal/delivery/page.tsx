"use client";

import { LegalDoc } from "@/components/LegalDoc";
import { deliveryCopy } from "@/lib/legalCopy";

export default function DeliveryPage() {
  return <LegalDoc render={(locale) => deliveryCopy[locale](true)} />;
}
