import type { Metadata } from "next";
import Link from "next/link";
import { MAX_COOK_COMMISSION_BPS } from "@localmeals/domain";
import { legal } from "@/lib/legal";

export const metadata: Metadata = { title: "Cook terms" };

const maxCommissionPercent = MAX_COOK_COMMISSION_BPS / 100;

export default function CookTermsPage() {
  return (
    <>
      <h1>Cook terms</h1>
      <p>
        These terms apply if you enroll or operate a kitchen on HomeSamayal, operated by {legal.entityName},{" "}
        {legal.address} (&quot;HomeSamayal&quot;, &quot;we&quot;, &quot;platform&quot;). By submitting an application
        or going LIVE you agree to them. Customer marketplace rules are in the{" "}
        <Link href="/legal/terms">Terms of service</Link>.
      </p>

      <h2>1. Your role</h2>
      <ul>
        <li>
          You are an <strong>independent home kitchen</strong>. You sell the food; HomeSamayal provides ordering,
          payment collection, notifications and customer support.
        </li>
        <li>
          An FSSAI registration is required before your kitchen can go <strong>LIVE</strong> and take paid orders.
          Food photos, menu names and licence details must be truthful; fake or misleading listings can be paused.
        </li>
        <li>
          Keep a valid payout UPI ID or bank note on file so we can settle after delivery. How payouts work is
          described below.
        </li>
      </ul>

      <h2>2. Kitchen standards (hygiene and quality)</h2>
      <ul>
        <li>
          Hygiene is your duty — hair, foreign objects, spoilage or unsafe food are serious. Customers report issues
          to HomeSamayal (WhatsApp Help / My orders), not by demanding cash from you directly.
        </li>
        <li>
          &quot;Didn&apos;t like the taste&quot; may lead to a food-only or goodwill refund; we will tell you when we
          action it.
        </li>
        <li>
          Hair, hygiene or food-safety complaints can mean a customer refund and that order being{" "}
          <strong>held out of your EOD payout</strong> while we review.
        </li>
        <li>Repeat or severe issues may pause your kitchen (and listings) until fixed.</li>
        <li>
          Honour your published cut-off, capacity and menu. Late, wrong or missing items can trigger support tickets
          and refunds.
        </li>
      </ul>

      <h2>3. Commission</h2>
      <p>
        HomeSamayal may deduct an admin-set <strong>commission on food net</strong> (percentage of the food amount
        after any cook week discount; never added to the customer bill). The rate for each order is snapshotted when
        the customer pays. Platform default and per-kitchen overrides are set in Admin; commission will not exceed{" "}
        {maxCommissionPercent}% of food net without a separate product change. Customer platform fees and delivery
        fees stay with the platform.
      </p>

      <h2>4. EOD payouts, holds and clawbacks</h2>
      <ul>
        <li>
          After meals are <strong>delivered</strong>, end-of-day (EOD) settlement batches food owed per cook and
          service date. Net to you ≈ food net − commission − any clawbacks.
        </li>
        <li>
          While automated Route transfers are unavailable, ops pays you outside the app (UPI/bank) and marks the
          settlement paid with a reference (UTR). Keep your payout details current.
        </li>
        <li>
          Orders on <strong>settlement hold</strong> (for example during a hygiene investigation) are not included in
          that EOD batch until released.
        </li>
        <li>
          If we refund a customer <strong>after</strong> that plate was already settled to you, we may recover the
          cook food amount (food net − commission already taken) as a <strong>clawback</strong> from a later EOD with
          delivered volume.
        </li>
      </ul>

      <h2>5. Menu, capacity and fulfilment</h2>
      <ul>
        <li>Post only what you can cook and fulfil in the stated window.</li>
        <li>Use cook-desk tools (sold-out, meal settings, fulfilment toggles) honestly when available.</li>
        <li>
          Delivery radius, pickup landmark and fees shown to customers must match what you can actually provide —
          see also the <Link href="/legal/delivery">Delivery &amp; pickup policy</Link> customers rely on.
        </li>
      </ul>

      <h2>6. Data and communications</h2>
      <p>
        We process your kitchen and payout data as described in the{" "}
        <Link href="/legal/privacy">Privacy policy</Link>. Operational WhatsApp messages (orders, cut-off, payouts)
        are part of running the kitchen on the platform.
      </p>

      <h2>7. Suspension and ending</h2>
      <p>
        We may pause or remove a kitchen for standards breaches, missing FSSAI/payout details, fraud, or legal risk.
        You may stop taking orders and ask support to deactivate; unsettled delivered orders still follow the payout
        rules above.
      </p>

      <h2>8. Disputes and governing law</h2>
      <p>
        Contact us via <Link href="/legal/contact">Contact &amp; grievances</Link>. These terms are governed by the
        laws of India; courts at Chennai, Tamil Nadu have jurisdiction.
      </p>

      <h2>9. Changes</h2>
      <p>
        We may update these cook terms; the effective date on legal pages changes when we do. Material money or
        standards changes may also be messaged on WhatsApp to LIVE kitchens.
      </p>
    </>
  );
}
