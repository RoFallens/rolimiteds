// Makes one real page per game mode from index.html, so search engines can list each mode:
//   over-under.html -> rolimiteds.pro/over-under, trade.html -> rolimiteds.pro/trade, ...
// Also writes 404.html and sitemap.xml.
// Run after editing index.html (the hourly workflow runs it too): node scripts/pages.mjs   (from the site folder)
import { readFile, writeFile } from "node:fs/promises";

const SITE = "https://rolimiteds.pro";
// path: [title, description]. Paths must match PATHS in index.html.
const PAGES = {
  "ranked": ["Ranked Roblox Limited Quiz – Weekly Leaderboard | RoLimiteds",
    "Race for the weekly leaderboard: guess Roblox limited values against the clock, 10 seconds a question."],
  "over-under": ["Over or Under: Guess Roblox Limited Values | RoLimiteds",
    "Is this Roblox limited's value over or under the number? Real Rolimons values, updated every hour."],
  "worth-more": ["Which Roblox Limited Is Worth More? | RoLimiteds",
    "Two Roblox limiteds, one pick: which one is worth more? Real Rolimons values, updated every hour."],
  "trade": ["W or L Trade? Roblox Trade Value Game | RoLimiteds",
    "Is this Roblox trade a W or an L? Test your trading instincts with real Rolimons values."],
  "daily": ["Daily Roblox Limited Challenge | RoLimiteds",
    "10 Roblox limited questions, the same for everyone. One try a day, then share your score."],
  "og": ["How OG Are You? Old Roblox Quiz | RoLimiteds",
    "Old games, old limiteds, old Roblox: Tix, Builders Club, the oof sound. Test how OG you really are."],
  "game-quiz": ["Roblox Game Quiz – Endless Questions | RoLimiteds",
    "Endless questions about well-known Roblox games: visits, creators, release years and more."],
  "leaderboard": ["Leaderboard | RoLimiteds",
    "This week's top RoLimiteds players in Ranked mode."],
};

const src = await readFile("index.html", "utf8");
const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
// Replaces one tag that must exist exactly once, so a changed index.html fails loudly instead of silently.
function swap(html, re, to) {
  const n = (html.match(new RegExp(re.source, "g")) || []).length;
  if (n !== 1) throw new Error(`expected one match for ${re}, found ${n}`);
  return html.replace(re, to);
}
function page(path, title, desc) {
  const url = `${SITE}/${path}`;
  let h = src;
  h = swap(h, /<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
  h = swap(h, /<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`);
  h = swap(h, /<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${url}">`);
  h = swap(h, /<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${url}">`);
  h = swap(h, /<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${esc(title.replace(/ \| RoLimiteds$/, ""))}">`);
  h = swap(h, /<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${esc(desc)}">`);
  return h;
}

for (const [path, [title, desc]] of Object.entries(PAGES)) await writeFile(`${path}.html`, page(path, title, desc));

// Unknown addresses: same app, but not listed by search engines.
await writeFile("404.html", swap(src, /<meta name="robots" content="[^"]*">/, `<meta name="robots" content="noindex">`)
  .replace(/<link rel="canonical" href="[^"]*">\n?/, ""));

const day = new Date().toISOString().slice(0, 10);
const urls = ["", ...Object.keys(PAGES)].map((p) =>
  `  <url>\n    <loc>${SITE}/${p}</loc>\n    <lastmod>${day}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>${p ? "0.8" : "1.0"}</priority>\n  </url>`);
await writeFile("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`);
console.log(`pages: ${Object.keys(PAGES).length} + 404.html + sitemap.xml`);
