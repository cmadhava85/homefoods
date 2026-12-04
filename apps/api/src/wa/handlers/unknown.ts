import { findCookByMobile } from "../../services/cookOps.js";
import type { WaSession } from "../session.js";

export async function handleUnknown(s: WaSession): Promise<object> {
  const { db, from, intent, wa, mobile, replies, waSafe, wt } = s;

  return await waSafe("UNKNOWN", async () => {
    const cookSender = await findCookByMobile(db, mobile);
    let waMenuOn = true;
    if (cookSender) {
      const { getFeatureFlags } = await import("../../services/featureFlags.js");
      const { isFeatureEnabled } = await import("@localmeals/domain");
      const flags = await getFeatureFlags(db);
      waMenuOn = isFeatureEnabled(flags, "cook_wa_menu_enabled");
    }
    await wa.send({
      to: from,
      body: cookSender
        ? `${wt("wa.cookWelcome")}\n\n${cookSender.kitchenName}`
        : wt("wa.unknownCustomer"),
      replyButtons: cookSender
        ? waMenuOn
          ? [
              { id: "Status", title: "Kitchen desk" },
              { id: "My menu", title: "My menu" },
              { id: "Menu", title: wt("wa.customerMenu") },
            ]
          : [
              { id: "Status", title: "Kitchen desk" },
              { id: "Cancel requests", title: "Requests" },
              { id: "Menu", title: wt("wa.customerMenu") },
            ]
        : [
            { id: "Menu", title: wt("wa.button.browseMenu") },
            { id: "Orders", title: wt("wa.button.myOrders") },
            { id: "Help", title: wt("wa.button.help") },
          ],
    });
    return { ok: true, intent: "UNKNOWN", replies: replies() };
  });
}
