import type { ReactNode } from "react";
import Link from "next/link";
import { FREE_SELF_DELIVERY_KM, LATE_ORDER_CLOSE_HOURS_BEFORE_DELIVERY, MAX_SELF_DELIVERY_KM } from "@localmeals/domain";
import { legal } from "@/lib/legal";
import type { LegalLocale } from "@/lib/legalCopyMeta";

export type { LegalLocale } from "@/lib/legalCopyMeta";
export { legalNav, legalSetupBanner } from "@/lib/legalCopyMeta";

type CopyFn = (ready: boolean) => ReactNode;

export const refundsCopy: Record<LegalLocale, CopyFn> = {
  en: () => (
    <>
      <h1>Cancellation &amp; refund policy</h1>
      <h2>Cancelling a paid or unpaid order</h2>
      <table className="legal-table">
        <thead>
          <tr>
            <th>When</th>
            <th>What happens</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Not yet paid</td>
            <td>Cancel any time; nothing is charged. Unpaid orders also expire on their own.</td>
          </tr>
          <tr>
            <td>Paid, before the kitchen&apos;s cut-off</td>
            <td>
              Cancel from My orders or on WhatsApp — full refund of what you paid for that day (food, delivery if any,
              and the platform fee when this was the only day in the checkout).
            </td>
          </tr>
          <tr>
            <td>Paid, after cut-off (cancel request)</td>
            <td>
              Send a <strong>cancel request</strong>. The cook has already planned your meal: if they{" "}
              <strong>accept</strong>, you get a full refund for that day; if they <strong>decline</strong>, the order
              stands and you are not refunded for that cancel ask.
            </td>
          </tr>
        </tbody>
      </table>
      <h2>Late orders (new order after cut-off)</h2>
      <p>
        This is separate from cancelling. After cut-off, some kitchens may still accept a{" "}
        <strong>late order request</strong> (a new meal for that day). Late requests close{" "}
        {LATE_ORDER_CLOSE_HOURS_BEFORE_DELIVERY} hours before the delivery window.
      </p>
      <ul>
        <li>If the cook declines before you pay, nothing is charged.</li>
        <li>
          If you already paid and the cook cannot fulfil the late order, we refund in full (same as when a kitchen
          cancels after payment).
        </li>
      </ul>
      <h2>When we refund automatically</h2>
      <ul>
        <li>The cook cancels, closes for the day, or runs out of capacity after you paid.</li>
        <li>A payment arrives after the order was already released or cancelled.</li>
        <li>The order could not be delivered because of the kitchen or our delivery partner.</li>
      </ul>
      <p>
        On a multi-day (week) plan, cancelling one day refunds that day; any week discount and the platform fee are
        rebalanced across the remaining days so you are never charged more than the days you keep.
      </p>
      <h2>Problems with your food</h2>
      <p>
        Wrong, missing, spoiled or unsafe food: report it from My orders within 24 hours of delivery, with a photo if
        possible. Depending on the issue we refund fully or partly, or arrange a replacement.
      </p>
      <h2>How and when refunds arrive</h2>
      <p>
        <strong>Instant credit (optional):</strong> when you cancel a paid order you can take the refund as HomeSamayal
        credit. It is added immediately and used first on your next order. Any part of an order you paid with credit
        always comes back as credit. You can ask support to move unused credit to your bank at any time.
      </p>
      <p>
        Refunds go back to the original payment method via Razorpay. UPI refunds usually arrive within 1–3 working days;
        cards and net-banking can take 5–7 working days, depending on your bank. You get a WhatsApp message when we start
        the refund.
      </p>
      <p>
        Questions: <Link href="/legal/contact">Contact &amp; grievances</Link>.
      </p>
    </>
  ),
  ta: () => (
    <>
      <h1>ரத்து &amp; பணத்திருப்பக் கொள்கை</h1>
      <h2>செலுத்திய / செலுத்தாத முன்பதிவை ரத்து செய்தல்</h2>
      <table className="legal-table">
        <thead>
          <tr>
            <th>எப்போது</th>
            <th>என்ன நடக்கும்</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>இன்னும் பணம் செலுத்தவில்லை</td>
            <td>எப்போது வேண்டுமானாலும் ரத்து செய்யலாம்; கட்டணம் இல்லை. செலுத்தாத முன்பதிவுகள் தானாகவும் காலாவதியாகும்.</td>
          </tr>
          <tr>
            <td>செலுத்தியது, சமையலறைக் கடைசி நேரத்துக்கு முன்</td>
            <td>
              என் முன்பதிவுகள் அல்லது WhatsApp வழியாக ரத்து செய்யுங்கள் — அந்த நாளுக்கான முழுத் தொகை திரும்பும் (உணவு,
              விநியோகம் இருந்தால், மற்றும் இந்த முன்பதிவில் ஒரே நாள் மட்டுமே இருந்தால் தளக் கட்டணம்).
            </td>
          </tr>
          <tr>
            <td>செலுத்தியது, கடைசி நேரத்துக்குப் பிறகு (ரத்துக் கோரிக்கை)</td>
            <td>
              <strong>ரத்துக் கோரிக்கை</strong> அனுப்புங்கள். சமையலர் ஏற்கனவே உணவைத் திட்டமிட்டிருப்பார்: அவர்கள்{" "}
              <strong>ஏற்றால்</strong> அந்த நாளுக்கு முழுத் திருப்பம்; <strong>நிராகரித்தால்</strong> முன்பதிவு
              நிற்கும், அந்தக் கோரிக்கைக்குத் திருப்பம் இல்லை.
            </td>
          </tr>
        </tbody>
      </table>
      <h2>தாமத முன்பதிவுகள் (கடைசி நேரத்துக்குப் பிறகு புதிய ஆர்டர்)</h2>
      <p>
        இது ரத்து செய்வதிலிருந்து வேறுபட்டது. கடைசி நேரத்துக்குப் பிறகு சில சமையலறைகள்{" "}
        <strong>தாமத முன்பதிவுக் கோரிக்கையை</strong> ஏற்கலாம். தாமதக் கோரிக்கைகள் விநியோக நேரத்துக்கு{" "}
        {LATE_ORDER_CLOSE_HOURS_BEFORE_DELIVERY} மணி நேரத்துக்கு முன் மூடப்படும்.
      </p>
      <ul>
        <li>பணம் செலுத்தும் முன் சமையலர் நிராகரித்தால் கட்டணம் இல்லை.</li>
        <li>நீங்கள் ஏற்கனவே செலுத்திவிட்டு சமையலரால் நிறைவேற்ற முடியாவிட்டால் முழுத் திருப்பம்.</li>
      </ul>
      <h2>தானாகத் திருப்பும் சூழல்கள்</h2>
      <ul>
        <li>சமையலர் ரத்து செய்தல், நாளை மூடுதல் அல்லது திறன் முடிந்த பிறகு.</li>
        <li>முன்பதிவு ஏற்கனவே விடுவிக்கப்பட்ட/ரத்து செய்யப்பட்ட பிறகு பணம் வருதல்.</li>
        <li>சமையலறை அல்லது விநியோகப் பங்குதாரர் காரணமாக விநியோகம் இயலாமை.</li>
      </ul>
      <p>
        பல நாள் (வார) திட்டத்தில் ஒரு நாளை ரத்து செய்தால் அந்த நாள் திரும்பும்; வாரத் தள்ளுபடி மற்றும் தளக் கட்டணம்
        மீதமுள்ள நாட்களுக்கு மறுசீரமைக்கப்படும்.
      </p>
      <h2>உணவில் சிக்கல்</h2>
      <p>
        தவறான / விடுபட்ட / கெட்டுப்போன / பாதுகாப்பற்ற உணவு: விநியோகத்துக்குப் பிறகு 24 மணி நேரத்துக்குள் என்
        முன்பதிவுகளில் புகாரளிக்கவும். முழு அல்லது பகுதித் திருப்பம் அல்லது மாற்று ஏற்பாடு செய்யப்படும்.
      </p>
      <h2>திருப்பம் எப்போது வரும்</h2>
      <p>
        <strong>உடனடி இருப்பு (விருப்பம்):</strong> செலுத்திய முன்பதிவை ரத்து செய்யும்போது HomeSamayal இருப்புத்
        தொகையாக எடுக்கலாம். அடுத்த முன்பதிவில் முதலில் பயன்படும்.
      </p>
      <p>
        பணத் திருப்பங்கள் Razorpay வழியாக அசல் முறைக்குச் செல்லும். UPI பொதுவாக 1–3 வேலை நாட்கள்; அட்டை / நெட்
        பேங்கிங் 5–7 வேலை நாட்கள். திருப்பம் தொடங்கும்போது WhatsApp செய்தி வரும்.
      </p>
      <p>
        கேள்விகள்: <Link href="/legal/contact">தொடர்பு &amp; குறை தீர்ப்பு</Link>.
      </p>
    </>
  ),
};

export const deliveryCopy: Record<LegalLocale, CopyFn> = {
  en: () => (
    <>
      <h1>Delivery &amp; pickup</h1>
      <ul>
        <li>We serve selected areas in Chennai, Tamil Nadu. Kitchens shown to you are the ones that serve your area.</li>
        <li>
          Cooks deliver themselves within about {MAX_SELF_DELIVERY_KM} km.{" "}
          <strong>Delivery within {FREE_SELF_DELIVERY_KM} km is free</strong>; beyond that a delivery charge may apply
          and is always shown before you pay. Pickup (where offered) has no delivery fee. Some orders may use a
          delivery partner — you&apos;ll get a tracking link.
        </li>
        <li>Delivery windows are shown on the kitchen page (Asia/Kolkata). Be reachable at the address you gave.</li>
        <li>If nobody answers at the door, the cook or partner may call; failed delivery after reasonable attempts may not be refunded.</li>
      </ul>
    </>
  ),
  ta: () => (
    <>
      <h1>விநியோகம் &amp; நேரில் பெறுதல்</h1>
      <ul>
        <li>சென்னை, தமிழ்நாட்டில் தேர்ந்தெடுக்கப்பட்ட பகுதிகளுக்குச் சேவை. உங்கள் பகுதிக்குச் சேவை செய்யும் சமையலறைகள் மட்டும் காட்டப்படும்.</li>
        <li>
          சமையலர்கள் சுமார் {MAX_SELF_DELIVERY_KM} km வரை தாங்களே விநியோகம் செய்வார்கள்.{" "}
          <strong>{FREE_SELF_DELIVERY_KM} km-க்குள் விநியோகம் இலவசம்</strong>; அதற்கு அப்பால் கட்டணம் இருக்கலாம் —
          பணம் செலுத்தும் முன் காட்டப்படும். நேரில் பெறுதலில் விநியோகக் கட்டணம் இல்லை. சில முன்பதிவுகள் பங்குதாரர்
          வழியாகச் செல்லலாம் — கண்காணிப்பு இணைப்பு கிடைக்கும்.
        </li>
        <li>விநியோக நேரம் சமையலறைப் பக்கத்தில் காட்டப்படும் (Asia/Kolkata). நீங்கள் கொடுத்த முகவரியில் தொடர்புக்கு இருங்கள்.</li>
        <li>கதவில் யாரும் இல்லையெனில் அழைக்கலாம்; நியாயமான முயற்சிகளுக்குப் பிறகு தோல்வியுற்ற விநியோகத்துக்குத் திருப்பம் இல்லாமல் போகலாம்.</li>
      </ul>
    </>
  ),
};

export const contactCopy: Record<LegalLocale, CopyFn> = {
  en: (ready) => (
    <>
      <h1>Contact &amp; grievances</h1>
      <h2>Support</h2>
      {ready && legal.supportPhone && legal.supportEmail ? (
        <ul>
          <li>WhatsApp / phone: {legal.supportPhone}</li>
          <li>Email: {legal.supportEmail}</li>
          <li>For an order, include its order ID (for example LM-…).</li>
        </ul>
      ) : (
        <p>
          Support WhatsApp and email will appear here once published for this environment. Until then, use{" "}
          <strong>Help</strong> on WhatsApp (if you already chat with HomeSamayal) or report an issue from{" "}
          <strong>My orders</strong> after you sign in.
        </p>
      )}
      <h2>Grievance Officer</h2>
      <p>Under the Consumer Protection (E-Commerce) Rules, 2020 and the DPDP Act, 2023:</p>
      {ready && legal.grievanceName && legal.grievanceEmail ? (
        <>
          <ul>
            <li>Name: {legal.grievanceName}</li>
            <li>Email: {legal.grievanceEmail}</li>
            <li>Address: {legal.address}</li>
          </ul>
          <p>We acknowledge complaints within 48 hours and aim to resolve them within one month of receipt.</p>
        </>
      ) : (
        <p>
          The named Grievance Officer and registered address will be listed here when company details are configured
          for this deployment. We still aim to acknowledge complaints within 48 hours once support channels are live.
        </p>
      )}
      <h2>Business details</h2>
      <ul>
        <li>{legal.entityName}</li>
        <li>{legal.address}</li>
        {legal.gstin ? <li>GSTIN: {legal.gstin}</li> : null}
        <li>Each kitchen&apos;s FSSAI registration is shown on its kitchen page.</li>
      </ul>
    </>
  ),
  ta: (ready) => (
    <>
      <h1>தொடர்பு &amp; குறை தீர்ப்பு</h1>
      <h2>ஆதரவு</h2>
      {ready && legal.supportPhone && legal.supportEmail ? (
        <ul>
          <li>WhatsApp / தொலைபேசி: {legal.supportPhone}</li>
          <li>மின்னஞ்சல்: {legal.supportEmail}</li>
          <li>முன்பதிவு தொடர்பாக LM-… போன்ற ஆர்டர் ஐடியைச் சேர்க்கவும்.</li>
        </ul>
      ) : (
        <p>
          இந்தச் சூழலுக்கு ஆதரவு WhatsApp மற்றும் மின்னஞ்சல் வெளியிடப்பட்ட பிறகு இங்கே தோன்றும். அதுவரை HomeSamayal
          WhatsApp-இல் <strong>Help</strong> பயன்படுத்தவும் அல்லது உள்நுழைந்த பிறகு <strong>என் முன்பதிவுகள்</strong>{" "}
          வழியாகப் புகாரளிக்கவும்.
        </p>
      )}
      <h2>குறை தீர்ப்பு அதிகாரி</h2>
      <p>நுகர்வோர் பாதுகாப்பு (மின்-வணிகம்) விதிகள், 2020 மற்றும் DPDP சட்டம், 2023 கீழ்:</p>
      {ready && legal.grievanceName && legal.grievanceEmail ? (
        <>
          <ul>
            <li>பெயர்: {legal.grievanceName}</li>
            <li>மின்னஞ்சல்: {legal.grievanceEmail}</li>
            <li>முகவரி: {legal.address}</li>
          </ul>
          <p>புகார்களை 48 மணி நேரத்துக்குள் ஒப்புக்கொண்டு, ஒரு மாதத்துக்குள் தீர்க்க இலக்கு வைக்கிறோம்.</p>
        </>
      ) : (
        <p>
          நிறுவன விவரங்கள் அமைக்கப்பட்ட பிறகு பெயரிடப்பட்ட குறை தீர்ப்பு அதிகாரி மற்றும் பதிவு முகவரி இங்கே
          பட்டியலிடப்படும். ஆதரவு வழிகள் இயங்கும்போது 48 மணி நேரத்துக்குள் ஒப்புதல் அளிக்க இலக்கு வைக்கிறோம்.
        </p>
      )}
      <h2>வணிக விவரங்கள்</h2>
      <ul>
        <li>{legal.entityName}</li>
        <li>{legal.address}</li>
        {legal.gstin ? <li>GSTIN: {legal.gstin}</li> : null}
        <li>ஒவ்வொரு சமையலறையின் FSSAI பதிவும் அதன் சமையலறைப் பக்கத்தில் காட்டப்படும்.</li>
      </ul>
    </>
  ),
};
