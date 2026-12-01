import type { Metadata } from "next";
import Link from "next/link";
import { GATEWAY_FEE_BPS, WEEK_DISCOUNT_PERCENT_MAX } from "@localmeals/domain";
import { legal } from "@/lib/legal";

export const metadata: Metadata = { title: "Terms of service" };

export default function TermsPage() {
  return (
    <>
      <h1>Terms of service</h1>
      <p>
        These terms govern your use of HomeSamayal (the website and WhatsApp ordering service) as a{" "}
        <strong>customer</strong>, operated by {legal.entityName}, {legal.address} (&quot;HomeSamayal&quot;,
        &quot;we&quot;). By placing an order or creating an account you agree to them.
      </p>
      <p>
        Independent kitchens (&quot;cooks&quot;) have a separate agreement:{" "}
        <Link href="/legal/cook-terms">Cook terms</Link>.
      </p>

      <h2>1. What HomeSamayal is</h2>
      <p>
        HomeSamayal is a <strong>marketplace</strong>. Each cook lists, prepares, packs and — unless pickup or
        another fulfilment option is shown — delivers the meal. The cook is the <strong>seller of the food</strong>{" "}
        and is responsible for preparation, hygiene, ingredients, allergen information and their FSSAI registration
        (shown on the kitchen page when LIVE). HomeSamayal provides ordering, payment collection, notifications and
        customer support — we are not the kitchen that cooks your meal.
      </p>

      <h2>2. Accounts</h2>
      <ul>
        <li>You sign in with an Indian mobile number verified by a one-time password sent on WhatsApp.</li>
        <li>You must be 18 or older, or order with a parent&apos;s or guardian&apos;s consent (Family / Child Pays).</li>
        <li>Keep access to your number secure; orders placed from your verified session are treated as yours.</li>
        <li>
          You can delete your account at any time from <Link href="/account">Account</Link> — see the{" "}
          <Link href="/legal/privacy">Privacy policy</Link>.
        </li>
      </ul>

      <h2>3. Orders, cut-off and prices</h2>
      <ul>
        <li>
          Each kitchen sets a cut-off time for each meal (Asia/Kolkata). Orders close at cut-off; any later request is
          at the cook&apos;s discretion (late-order rules may apply).
        </li>
        <li>
          An order is confirmed only after payment succeeds. Unpaid orders are released automatically after the
          payment window shown at checkout.
        </li>
        <li>
          Food prices are set by the cook and shown before you pay. A <strong>platform fee once per checkout</strong>{" "}
          (not once per day on a week cart) may apply — the amount on the kitchen page and at checkout is authoritative.
          Cooks may offer a week-plan food discount (up to {WEEK_DISCOUNT_PERCENT_MAX}%) when you book enough{" "}
          <strong>meal days in one checkout</strong> (not merely ordering days in advance). Delivery and the platform
          fee are never discounted.
        </li>
        <li>
          When the payment convenience fee is enabled, a charge covering payment processing (about{" "}
          {GATEWAY_FEE_BPS.LINK / 100}% for UPI/card/netbanking links, {GATEWAY_FEE_BPS.UPI_QR / 100}% for UPI QR at
          pickup) is shown separately before you pay. If that fee is off for your checkout, you will not see it. It is
          refunded together with the order when charged.
        </li>
        <li>
          HomeSamayal credit (from refunds you choose to take as credit) is applied automatically at checkout, has no
          cash value outside HomeSamayal, and can be refunded to your bank on request via support.
        </li>
        <li>Quantities are limited by each kitchen&apos;s daily capacity.</li>
        <li>
          Delivery and pickup rules are in the <Link href="/legal/delivery">Delivery &amp; pickup policy</Link>.
        </li>
      </ul>

      <h2>4. Payments</h2>
      <p>
        Payments are processed by Razorpay (UPI, cards, net-banking). HomeSamayal never sees or stores your card or
        UPI PIN. Cancellations and refunds follow the{" "}
        <Link href="/legal/refunds">Cancellation &amp; refund policy</Link>.
      </p>

      <h2>5. Food safety, allergies and complaints</h2>
      <ul>
        <li>
          Home kitchens may handle common allergens (milk, nuts, gluten, sesame, etc.). If you have an allergy, check
          the plate notes and message support before ordering when unsure.
        </li>
        <li>
          Report wrong, missing, spoiled or unsafe food from <Link href="/orders">My orders</Link> (ideally within 24
          hours of delivery, with a photo when possible) or via WhatsApp Help. We investigate and may refund fully or
          partly, hold a kitchen&apos;s payout for that order, or pause the kitchen.
        </li>
        <li>
          Ask HomeSamayal for money fixes — do not demand cash refunds from the cook outside the app. Taste preference
          (&quot;didn&apos;t like it&quot;) is handled case by case; hygiene and food-safety issues are treated more
          seriously.
        </li>
      </ul>

      <h2>6. Reviews and conduct</h2>
      <p>
        When reviews are enabled, they must be honest and about your own completed paid order. Do not post abusive,
        unlawful or personal information. We may remove content or suspend accounts that misuse the service, place
        fraudulent orders or abuse cooks or delivery partners.
      </p>

      <h2>7. Liability</h2>
      <p>
        To the extent permitted by law, HomeSamayal&apos; liability for any order is limited to the amount you paid for
        that order. Nothing in these terms limits your rights under the Consumer Protection Act, 2019.
      </p>

      <h2>8. Disputes and governing law</h2>
      <p>
        Contact us first via <Link href="/legal/contact">Contact &amp; grievances</Link>. These terms are governed by
        the laws of India; courts at Chennai, Tamil Nadu have jurisdiction.
      </p>

      <h2>9. Changes</h2>
      <p>
        We may update these terms; the effective date below changes when we do. Material changes may be notified on
        WhatsApp or on this page.
      </p>
    </>
  );
}
