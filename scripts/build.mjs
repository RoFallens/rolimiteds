// Builds data.json for the site. Run by .github/workflows/update.yml every hour,
// or by hand: node scripts/build.mjs   (from the site folder)
//
// Every run: item values from Rolimons, live player counts from Rolimons' game list.
// Only when missing or stale (kept in data/cache.json between runs):
//   item details from the Roblox catalog (Limited or Limited U, year, stock, favorites)
//   item and game pictures from Roblox (their links expire after 180 days)
//   game details from Roblox (visits, created, creator, likes)
import { readFile, writeFile, mkdir } from "node:fs/promises";

const UA = { "User-Agent": "w-or-l-site/1.0" };
const DAY = 864e5;
const now = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

async function get(url, opt = {}, tries = 5) {
  for (let i = 0; ; i++) {
    let r;
    try { r = await fetch(url, { ...opt, headers: { ...UA, ...(opt.headers || {}) } }); }
    catch (e) { if (i >= tries) throw e; await sleep(1500 * (i + 1)); continue; }
    if (r.ok) return r.json();
    if (r.status === 429 || r.status >= 500) { if (i >= tries) throw new Error(`${url} -> ${r.status}`); await sleep(3000 * (i + 1)); continue; }
    throw new Error(`${url} -> ${r.status}`);
  }
}
// Runs fn over list with a few requests at a time.
async function pool(list, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const k = i++; await fn(list[k], k); } }));
}

let cache = { items: {}, places: {}, games: {} };
try { cache = { ...cache, ...JSON.parse(await readFile("data/cache.json", "utf8")) }; } catch {}

/* ---------- items ---------- */
const roli = await get("https://api.rolimons.com/items/v2/itemdetails");
const ids = Object.keys(roli.items || {});
if (ids.length < 500) throw new Error("Rolimons sent too few items");

// Catalog details: Limited vs Limited U, year, stock, favorites. These never change, so only new items.
const needMeta = ids.filter((id) => !cache.items[id]?.m);
let csrf = "";
for (const part of chunks(needMeta, 100)) {
  const body = JSON.stringify({ items: part.map((id) => ({ itemType: "Asset", id: +id })) });
  for (let k = 0; k < 6; k++) {
    const r = await fetch("https://catalog.roblox.com/v1/catalog/items/details", {
      method: "POST", body, headers: { ...UA, "content-type": "application/json", "x-csrf-token": csrf },
    });
    if (r.status === 403 && r.headers.get("x-csrf-token")) { csrf = r.headers.get("x-csrf-token"); continue; }
    if (r.status === 429) { await sleep(4000 * (k + 1)); continue; }
    if (!r.ok) { console.warn("catalog", r.status); break; }
    for (const d of (await r.json()).data || []) {
      const c = (cache.items[d.id] ||= {});
      const res = d.itemRestrictions || [];
      c.m = 1;
      c.u = res.includes("LimitedUnique") ? 1 : 0;
      c.y = d.itemCreatedUtc ? +d.itemCreatedUtc.slice(0, 4) : 0;
      c.q = d.totalQuantity || 0;
      c.f = d.favoriteCount || 0;
      c.ty = d.assetType || 0;
    }
    break;
  }
  await sleep(400);
}
// Favorites change slowly; refresh them about once a month by dropping the flag in small batches.
for (const id of ids.filter((id) => cache.items[id]?.m && Math.random() < 1 / 720)) cache.items[id].m = 0;

// Pictures: 420x420, refreshed every 30 days.
const needImg = ids.filter((id) => !cache.items[id]?.i || now - (cache.items[id].it || 0) > 30 * DAY);
await pool(chunks(needImg, 100), 2, async (part) => {
  try {
    const d = await get(`https://thumbnails.roblox.com/v1/assets?assetIds=${part.join(",")}&size=420x420&format=Webp`);
    for (const t of d.data || []) if (t.state === "Completed" && t.imageUrl) {
      const c = (cache.items[t.targetId] ||= {});
      c.i = t.imageUrl; c.it = now;
    }
  } catch (e) { console.warn("thumbs", e.message); }
});

// Rolimons row: [name, acronym, rap, value, default value, demand, trend, projected, hyped, rare]
const items = [];
for (const id of ids) {
  const r = roli.items[id], c = cache.items[id] || {};
  if (!r || !(r[2] > 0 || r[3] > 0) || !c.i) continue;
  items.push({
    id: +id, n: r[0], a: r[1] || "", r: r[2], v: r[3] > 0 ? r[3] : 0, d: r[5], t: r[6],
    p: r[7] === 1 ? 1 : 0, x: r[9] === 1 ? 1 : 0, u: c.u || 0, y: c.y || 0, q: c.q || 0, f: c.f || 0, ty: c.ty || 0, i: c.i,
  });
}

/* ---------- games ---------- */
const clean = (s) => String(s)
  .replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, " ")
  .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}\u{1F1E6}-\u{1F1FF}]/gu, " ")
  .replace(/\s*[|:–-]\s*(update|new|event|free|beta|release|x\d|\d+x|season).*$/i, "")
  .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}!?']+$/gu, "")
  .replace(/\s{2,}/g, " ").trim();
const list = await get("https://api.rolimons.com/games/v1/gamelist");
const all = Object.entries(list.games || {}).map(([p, g]) => ({ p: +p, n: g[0], pl: g[1] || 0, ic: g[2] }));
const classics = [1818, 189707, 47324, 192800, 13822889, 17541193, 54865335, 69184822, 137885680, 185655149, 164051105, 142823291, 183364845,
  155615604, 277751860, 286090429, 205224386, 379614936, 566399244, 370731277, 920587237, 1224212277, 735030788, 738339342, 863266079, 606849621,
  893973440, 1554960397, 2317712696, 1537690962, 1962086868, 1417427737, 2788229376, 4520749081, 3260590327, 2753915549, 4623386862, 4924922222,
  5130598377, 6516141723, 6284583030, 9872472334, 8737899170, 12411473842];
const byPlayers = all.slice().sort((a, b) => b.pl - a.pl);
// Order matters: new places are looked up in this order (classics, then the most played, then old ones).
const byPlace = new Map(all.map((g) => [g.p, g]));
const pick = new Map();
for (const p of classics) pick.set(p, byPlace.get(p) || { p, n: "", pl: 0 });
for (const g of byPlayers.slice(0, 450)) if (!pick.has(g.p)) pick.set(g.p, g);
for (const g of all.filter((g) => g.p < 400e6).sort((a, b) => b.pl - a.pl)) if (!pick.has(g.p)) pick.set(g.p, g);
const places = [...pick.values()];

// place id -> universe id never changes. Roblox allows about one lookup a second here,
// so each run looks up at most MAX_LOOKUPS new places (most popular first) and the rest come next run.
const MAX_LOOKUPS = +(process.env.MAX_LOOKUPS || 120);
let looked = 0;
for (const g of places.filter((g) => !cache.places[g.p])) {
  if (looked >= MAX_LOOKUPS) break;
  looked++;
  for (let k = 0; k < 4; k++) {
    const r = await fetch(`https://apis.roblox.com/universes/v1/places/${g.p}/universe`, { headers: UA }).catch(() => null);
    if (r?.ok) { const d = await r.json(); if (d.universeId) cache.places[g.p] = d.universeId; break; }
    if (r?.status === 429) { await sleep(20000); continue; }
    break;
  }
  await sleep(1100);
}

// details + likes + icon, refreshed daily
const unis = [...new Set(places.map((g) => cache.places[g.p]).filter(Boolean))];
const stale = unis.filter((u) => !cache.games[u] || now - (cache.games[u].t || 0) > DAY);
await pool(chunks(stale, 50), 2, async (part) => {
  try {
    const [det, vot, ico] = await Promise.all([
      get(`https://games.roblox.com/v1/games?universeIds=${part.join(",")}`),
      get(`https://games.roblox.com/v1/games/votes?universeIds=${part.join(",")}`),
      get(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${part.join(",")}&size=512x512&format=Webp`),
    ]);
    for (const d of det.data || []) {
      cache.games[d.id] = {
        ...(cache.games[d.id] || {}), t: now, n: d.name, c: d.creator?.name || "", ct: d.creator?.type || "",
        v: d.visits || 0, y: d.created ? +d.created.slice(0, 4) : 0, mp: d.maxPlayers || 0, fv: d.favoritedCount || 0,
        g: d.genre_l1 || d.genre || "", ds: (d.description || "").slice(0, 400), rp: d.rootPlaceId,
      };
    }
    for (const v of vot.data || []) if (cache.games[v.id]) { cache.games[v.id].up = v.upVotes || 0; cache.games[v.id].dn = v.downVotes || 0; }
    for (const t of ico.data || []) if (cache.games[t.targetId] && t.state === "Completed") cache.games[t.targetId].i = t.imageUrl;
  } catch (e) { console.warn("games", e.message); }
});

const games = [];
const seen = new Set();
for (const g of places) {
  const u = cache.places[g.p], c = u && cache.games[u];
  if (!c || !c.i || seen.has(u)) continue;
  const name = clean(c.n || g.n);
  if (name.length < 3 || c.v < 1e5 || /\btest(ing)?\b|'s place\b|\bplace\s*\d+$|\bbeta\b/i.test(name)) continue;
  seen.add(u);
  const like = c.up + c.dn > 50 ? Math.round((c.up / (c.up + c.dn)) * 100) : 0;
  games.push({ id: u, p: c.rp || g.p, n: name, c: c.c, y: c.y, v: c.v, pl: g.pl, mp: c.mp, fv: c.fv, lk: like, g: c.g, ds: c.ds, i: c.i });
}

await mkdir("data", { recursive: true });
await writeFile("data/cache.json", JSON.stringify(cache));
await writeFile("data.json", JSON.stringify({ t: now, items, games }));
console.log(`items ${items.length}, games ${games.length}, limited U ${items.filter((x) => x.u).length}, valued ${items.filter((x) => x.v).length}`);
