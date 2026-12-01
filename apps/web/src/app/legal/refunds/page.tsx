"use client";

import { LegalDoc } from "@/components/LegalDoc";
import { refundsCopy } from "@/lib/legalCopy";

export default function RefundsPage() {
  return <LegalDoc render={(locale) => refundsCopy[locale](true)} />;
}
