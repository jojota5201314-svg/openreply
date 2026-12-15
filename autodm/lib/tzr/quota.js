// 額度:Apify 這個月用了多少(Claude 的餘額官方不開放程式查,只給連結)
import { json, isAdmin, unauthorized } from "../auth.js";
import { env } from "../env.js";

export async function GET(request) {
  if (!isAdmin(request)) return unauthorized();
  let apify = null;
  try {
    const r = await fetch("https://api.apify.com/v2/users/me/limits", { headers: { Authorization: "Bearer " + env("APIFY_TOKEN") }, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) apify = { error: r.status === 401 ? "Apify 鑰匙不對" : "查不到(" + r.status + ")" };
    else {
      const d = j.data || {};
      apify = { used: d.current?.monthlyUsageUsd ?? null, limit: d.limits?.maxMonthlyUsageUsd ?? null, resetAt: d.monthlyUsageCycle?.endAt || null };
    }
  } catch (e) { apify = { error: "查不到:" + e.message }; }
  return json({ apify });
}
