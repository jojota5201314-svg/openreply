// 本週菜單:從收藏的食譜排一個人一週的午餐、晚餐;早餐自己填
import { json, readJson, isAdmin, unauthorized } from "../auth.js";
import { tq, fixRecipe } from "../tz_db.js";
import { claude } from "../tz_ai.js";

const DAY = 86400000;
// 台灣時間這週的星期一
function weekStart(offset = 0) {
  const t = new Date(Date.now() + 8 * 3600000);
  const dow = (t.getUTCDay() + 6) % 7;
  const mon = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()) - dow * DAY + offset * 7 * DAY);
  return mon.toISOString().slice(0, 10);
}
const keyOf = (w) => "menu:" + w;

async function recipes() {
  const rows = await tq("SELECT id, title, thumb, data FROM tz_posts WHERE status = '完成' AND data->'recipe' IS NOT NULL AND jsonb_typeof(data->'recipe') <> 'null'");
  return rows.map((r) => ({ ...r, data: fixRecipe(r.data || {}) })).filter((r) => r.data.recipe && (r.data.recipe.ingredients?.length || r.data.recipe.steps?.length))
    .map((r) => ({ id: r.id, dish: r.data.recipe.dish || r.title, type: r.data.recipe.type || "", servings: Number(r.data.recipe.servings) || null, ing: r.data.recipe.ingredients || [], thumb: r.thumb }));
}
async function load(w) { const [r] = await tq("SELECT v FROM tz_settings WHERE k = $1", [keyOf(w)]); try { return r ? JSON.parse(r.v) : null; } catch { return null; } }
async function save(w, m) { await tq("INSERT INTO tz_settings (k, v) VALUES ($1, $2) ON CONFLICT (k) DO UPDATE SET v = $2", [keyOf(w), JSON.stringify(m)]); }

// 本週要買:把用到的食材加起來,份量換算成 1 人份
function shopping(m, list) {
  const map = new Map(list.map((r) => [r.id, r]));
  const acc = new Map();
  for (const d of m.days) for (const meal of ["lunch", "dinner"]) {
    const s = d[meal]; const r = s?.id && map.get(s.id); if (!r) continue;
    for (const i of r.ing) {
      const name = (i?.name || "").trim(); if (!name) continue;
      const k = name + "|" + (i.unit || "");
      const a = acc.get(k) || { name, unit: i.unit || "", qty: 0, hasQty: false, dishes: new Set() };
      if (typeof i.qty === "number" && i.qty > 0) { a.qty += r.servings ? i.qty / r.servings : i.qty; a.hasQty = true; }
      a.dishes.add(r.dish); acc.set(k, a);
    }
  }
  return [...acc.values()].map((a) => ({ name: a.name, qty: a.hasQty ? Math.round(a.qty * 10) / 10 : null, unit: a.unit, dishes: [...a.dishes] }));
}

async function generate(w, keepBreakfast) {
  const list = await recipes();
  if (!list.length) throw new Error("還沒有整理好的食譜");
  const lines = list.map((r) => `${r.id}|${r.dish}|${r.type}|${r.ing.map((i) => i.name).filter(Boolean).slice(0, 12).join("、")}`).join("\n");
  const sys = `你是幫一個人排一週家常菜單的助手。只用繁體中文、台灣用語。`;
  const user = `下面是使用者收藏的食譜(id|菜名|類型|食材):\n${lines}\n\n請排星期一到星期日、每天的午餐和晚餐(早餐她自己決定,不用排),一個人吃。
規則:
- 優先用上面的食譜,填它的 id 和菜名。甜點、飲品、醬料不要當正餐,但可以寫在 note 建議當點心或拿來搭配。
- 同一道菜一週最多出現 2 次,不要連續兩餐一樣;肉、海鮮、蛋豆、湯麵輪流,葷素搭配。
- 一個人煮很麻煩,可以安排「晚餐煮 2 人份,隔天午餐吃剩的」,這時隔天午餐填同一個 id,note 寫「昨晚剩的帶便當」。
- 收藏的食譜不夠排滿時,可以補簡單的家常菜,id 填 null,菜名寫清楚,note 寫「收藏裡沒有,簡單做」;也可以安排一兩餐外食,id 填 null、dish 寫「外食」。
- 每餐可以加一句 note(例:配燙青菜、加一碗白飯);沒有就空字串。
輸出 JSON:{"days":[{"lunch":{"id":數字或null,"dish":"菜名","note":""},"dinner":{"id":數字或null,"dish":"菜名","note":""}} 共 7 天,從星期一開始],"tips":["這週的備料小提醒,例如週日先把肉分裝冷凍,1~3 句"]}`;
  const out = await claude(sys, user, { asJson: true, maxTokens: 4000, timeoutMs: 120000 });
  const ids = new Set(list.map((r) => r.id));
  const fix = (s) => { s = s && typeof s === "object" ? s : {}; const id = ids.has(Number(s.id)) ? Number(s.id) : null; const r = id && list.find((x) => x.id === id);
    return { id, dish: r ? r.dish : String(s.dish || "自由發揮"), note: String(s.note || "") }; };
  const old = keepBreakfast ? await load(w) : null;
  const days = Array.from({ length: 7 }, (_, i) => { const d = (out.days || [])[i] || {}; return { breakfast: old?.days?.[i]?.breakfast || "", lunch: fix(d.lunch), dinner: fix(d.dinner) }; });
  const m = { week: w, made: Date.now(), days, tips: Array.isArray(out.tips) ? out.tips.slice(0, 4).map(String) : [] };
  m.shopping = shopping(m, list);
  await save(w, m);
  return m;
}

export async function GET(request) {
  if (!isAdmin(request)) return unauthorized();
  const off = Number(new URL(request.url).searchParams.get("w") || 0) === 1 ? 1 : 0;
  const w = weekStart(off);
  const [m, list] = [await load(w), await recipes()];
  return json({ week: w, menu: m, recipes: list.map(({ id, dish, type, thumb }) => ({ id, dish, type, thumb })) });
}
export async function POST(request) {
  if (!isAdmin(request)) return unauthorized();
  const b = await readJson(request);
  const w = b.week && /^\d{4}-\d{2}-\d{2}$/.test(b.week) ? b.week : weekStart();
  if (b.action === "generate") return json({ week: w, menu: await generate(w, true) });
  const m = await load(w);
  if (!m) return json({ error: "這週還沒有菜單" }, 400);
  const i = Number(b.day); if (!(i >= 0 && i < 7)) return json({ error: "日期不對" }, 400);
  if (b.action === "breakfast") m.days[i].breakfast = String(b.text || "").slice(0, 200);
  else if (b.action === "set" && ["lunch", "dinner"].includes(b.meal)) {
    const list = await recipes(); const r = list.find((x) => x.id === Number(b.id));
    m.days[i][b.meal] = r ? { id: r.id, dish: r.dish, note: "" } : { id: null, dish: String(b.dish || "自由發揮").slice(0, 60), note: "" };
    m.shopping = shopping(m, list);
  } else return json({ error: "不懂這個動作" }, 400);
  await save(w, m);
  return json({ week: w, menu: m });
}
