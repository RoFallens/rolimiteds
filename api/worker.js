// W or L API: links Roblox accounts and keeps the leaderboards.
// Runs as a Cloudflare Worker with a D1 database bound as DB (see wrangler.toml and schema.sql).
//
// Linking proves the account is yours without a password: the site gives you three words,
// you save a costume (outfit) with that name on Roblox, and /link/verify finds it in your
// public outfit list. Nothing else of yours is read.

const UA = { "User-Agent": "w-or-l-site/1.0" };
const WORDS = ("apple tiger rocket pizza bacon noob ninja pirate dragon robot castle sword shield crown candy cookie " +
  "rainbow thunder comet planet galaxy penguin turtle panda koala falcon shark whale lemon mango cherry " +
  "banana dino wizard knight jungle desert island volcano meteor laser pixel brick block tower bridge " +
  "garden forest river ocean summer winter frost flame storm cloud sunny lucky happy speedy giant tiny").split(" ");

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", ...CORS },
});
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, authorization",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};
const err = (code, status = 400) => json({ error: code }, status);
const now = () => Math.floor(Date.now() / 1000);
const pickWords = () => {
  const r = crypto.getRandomValues(new Uint32Array(3));
  return [...r].map((x) => WORDS[x % WORDS.length]).join(" ");
};
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z]+/g, " ").trim();

// Roblox often refuses requests from Cloudflare's servers, so on failure the same call
// is retried through roproxy.com, a public mirror of the Roblox APIs.
async function rbx(url, opt) {
  const go = (u) => fetch(u, { ...opt, headers: { ...UA, ...(opt?.headers || {}) } });
  let r = await go(url);
  if (!r.ok && url.includes(".roblox.com")) r = await go(url.replace(".roblox.com", ".roproxy.com"));
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return r.json();
}
async function headshot(id) {
  try {
    const d = await rbx(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${id}&size=150x150&format=Png`);
    return d.data?.[0]?.imageUrl || "";
  } catch { return ""; }
}

// Inventory value from Rolimons, at most once every 10 minutes per user.
async function refreshValue(env, u, force) {
  if (!force && u.value_at && now() - u.value_at < 600) return u;
  try {
    const d = await rbx(`https://api.rolimons.com/players/v1/playerinfo/${u.id}`);
    if (d.success) {
      u.value = d.privacy_enabled ? null : d.value ?? null;
      u.rap = d.privacy_enabled ? null : d.rap ?? null;
      u.private = d.privacy_enabled ? 1 : 0;
    }
  } catch {}
  u.value_at = now();
  if (!u.avatar || force) u.avatar = (await headshot(u.id)) || u.avatar;
  await env.DB.prepare("UPDATE users SET value=?, rap=?, private=?, value_at=?, avatar=? WHERE id=?")
    .bind(u.value, u.rap, u.private, u.value_at, u.avatar, u.id).run();
  return u;
}

async function auth(req, env) {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!t) return null;
  const row = await env.DB.prepare("SELECT u.* FROM tokens t JOIN users u ON u.id=t.id WHERE t.token=?").bind(t).first();
  return row || null;
}

const pub = (u) => ({ id: u.id, name: u.name, display: u.display, avatar: u.avatar, value: u.value, rap: u.rap, private: !!u.private });

// ---------- ranked: the server asks the questions, keeps the answers and the clock ----------
// The leaderboard only takes scores from here, so nobody can send made-up points.
const LIMIT_MS = 10000, GRACE_MS = 1500, LIVES = 3;
const rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
// Weeks start on Monday 00:00 UTC; the board resets every week.
function weekOf(t = Date.now()) {
  const d = new Date(t); d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return { key: d.toISOString().slice(0, 10), ends: d.getTime() + 7 * 864e5 };
}

// Item and game data comes from the site's own data.json, refreshed hourly by GitHub.
// well-known classics (same list the data script starts from)
const CLASSICS = new Set([1818, 189707, 47324, 192800, 13822889, 17541193, 54865335, 69184822, 137885680, 185655149, 164051105, 142823291, 183364845, 155615604, 277751860, 286090429, 205224386, 379614936, 566399244, 370731277, 920587237, 1224212277, 735030788, 738339342, 863266079, 606849621]);
let DATA = null, DATA_AT = 0;
// Live values straight from Rolimons, cached 10 minutes, so the site never waits for the hourly GitHub job.
let LIVE = null, LIVE_AT = 0;
async function live() {
  if (LIVE && Date.now() - LIVE_AT < 10 * 60e3) return LIVE;
  try {
    const r = await fetch("https://api.rolimons.com/items/v2/itemdetails", { headers: { "User-Agent": "rolimiteds-site/1.0" }, cf: { cacheTtl: 600, cacheEverything: true } });
    const j = r.ok ? await r.json() : null;
    if (j && j.items && Object.keys(j.items).length > 500) {
      const items = {};
      for (const [id, x] of Object.entries(j.items)) items[id] = [x[2], x[3] > 0 ? x[3] : 0, x[5], x[6], x[7] === 1 ? 1 : 0, x[9] === 1 ? 1 : 0];
      LIVE = { t: Date.now(), items }; LIVE_AT = Date.now();
    }
  } catch (e) { console.error("rolimons", e); }
  return LIVE;
}
const overlay = (items, L) => { if (!L) return items; for (const x of items) { const l = L.items[x.id]; if (l) { x.r = l[0]; x.v = l[1]; x.d = l[2]; x.t = l[3]; x.p = l[4]; x.x = l[5]; } } return items; };

async function data(env) {
  if (DATA && Date.now() - DATA_AT < 10 * 60e3) return DATA;
  let d = env.DATA_LOCAL;
  if (!d) {
    const r = await fetch(env.DATA_URL || "https://raw.githubusercontent.com/RoFallens/rolimiteds/main/data.json", { cf: { cacheTtl: 600 } });
    if (!r.ok) throw new Error("data.json " + r.status);
    d = await r.json();
  }
  overlay(d.items, await live());
  DATA = {
    items: d.items.filter((x) => x.v > 0 && x.i && x.p !== 1),
    old: d.games.filter((x) => x.i && x.y && x.y <= 2016 && (CLASSICS.has(x.p) || x.v >= 3e8)),
  };
  DATA_AT = Date.now();
  return DATA;
}
const niceLine = (t, v) => { const p = 10 ** Math.max(0, Math.floor(Math.log10(t)) - 1); let r = Math.round(t / p) * p; if (r === v) r += p; return r; };
function newQuestion(items, n, seen) {
  let it;
  for (let k = 0; k < 50; k++) { it = items[Math.floor(rand() * items.length)]; if (!seen.includes(it.id)) break; }
  // the number gets closer to the real value as the run goes on
  const lo = Math.max(0.05, 0.25 - n * 0.012), f = lo + rand() * 0.15;
  const line = niceLine(rand() < 0.5 ? it.v * (1 - f) : it.v * (1 + f), it.v);
  return { it, line, up: it.v > line ? 1 : 0 };
}
const qOut = (q) => ({ id: q.it.id, n: q.it.n, a: q.it.a || "", i: q.it.i, u: q.it.u ? 1 : 0, y: q.it.y || 0, line: q.line, ms: LIMIT_MS });

async function rankedInfo(env, uid) {
  const w = weekOf();
  const mine = await env.DB.prepare("SELECT score FROM ranked WHERE uid=? AND week=?").bind(uid, w.key).first();
  const all = await env.DB.prepare("SELECT MAX(score) s FROM ranked WHERE uid=?").bind(uid).first();
  let rank = null;
  if (mine) rank = (await env.DB.prepare("SELECT COUNT(*) n FROM ranked WHERE week=? AND score>?").bind(w.key, mine.score).first()).n + 1;
  const total = (await env.DB.prepare("SELECT COUNT(*) n FROM ranked WHERE week=?").bind(w.key).first()).n;
  return { week: mine?.score ?? null, best: all?.s ?? null, rank, total, ends: w.ends };
}

// ---------- game of the day vote: 4 old games a day, chosen the same way for everyone ----------
const dayKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
function seeded(str) {
  let s = [...str].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7);
  return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}
function voteOptions(old, day) {
  const r = seeded("vote" + day), pool = old.slice(), out = [];
  while (out.length < 4 && pool.length) out.push(pool.splice(Math.floor(r() * pool.length), 1)[0]);
  return out.map((g) => ({ p: g.p, n: g.n, i: g.i, y: g.y, c: g.c }));
}
async function voterId(req, env, day) {
  const u = await auth(req, env);
  if (u) return "u" + u.id;
  const ip = req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "local";
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("rl" + day + ip));
  return "ip" + [...new Uint8Array(h)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function voteState(req, env) {
  const d = await data(env), day = dayKey(), yday = dayKey(Date.now() - 864e5);
  const opts = voteOptions(d.old, day), me = await voterId(req, env, day);
  const { results } = await env.DB.prepare("SELECT place, COUNT(*) n FROM votes WHERE day=? GROUP BY place").bind(day).all();
  const mine = await env.DB.prepare("SELECT place FROM votes WHERE day=? AND voter=?").bind(day, me).first();
  const prev = (await env.DB.prepare("SELECT place, COUNT(*) n FROM votes WHERE day=? GROUP BY place ORDER BY n DESC LIMIT 1").bind(yday).first());
  const yOpts = voteOptions(d.old, yday);
  const win = prev ? yOpts.find((g) => g.p === prev.place) : yOpts[0];
  return {
    day, options: opts, counts: Object.fromEntries(results.map((r) => [r.place, r.n])), mine: mine?.place ?? null,
    winner: win ? { ...win, votes: prev?.n || 0 } : null, ends: Date.parse(day) + 864e5,
  };
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};

    try {
      switch (url.pathname) {
        case "/link/start": {
          const name = String(body.username || "").trim();
          if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return err("not_found", 404);
          const d = await rbx("https://users.roblox.com/v1/usernames/users", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ usernames: [name], excludeBannedUsers: true }),
          });
          const u = d.data?.[0];
          if (!u) return err("not_found", 404);
          const words = pickWords();
          await env.DB.prepare("INSERT INTO pending (id, words, created) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET words=excluded.words, created=excluded.created")
            .bind(u.id, words, now()).run();
          return json({ id: u.id, name: u.name, display: u.displayName, avatar: await headshot(u.id), words });
        }

        case "/link/verify": {
          const id = Number(body.id);
          const p = await env.DB.prepare("SELECT * FROM pending WHERE id=?").bind(id).first();
          if (!p || now() - p.created > 3600) return err("expired");
          let found = env.DEV_SKIP_VERIFY === "1";
          if (!found) {
            const d = await rbx(`https://avatar.roblox.com/v1/users/${id}/outfits?page=1&itemsPerPage=100`);
            found = (d.data || []).some((o) => norm(o.name) === norm(p.words));
          }
          if (!found) return err("no_costume");
          const prof = await rbx(`https://users.roblox.com/v1/users/${id}`);
          await env.DB.prepare(`INSERT INTO users (id, name, display, points, created) VALUES (?,?,?,0,?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name, display=excluded.display`).bind(id, prof.name, prof.displayName, now()).run();
          await env.DB.prepare("DELETE FROM pending WHERE id=?").bind(id).run();
          const token = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
          await env.DB.prepare("INSERT INTO tokens (token, id, created) VALUES (?,?,?)").bind(token, id, now()).run();
          let u = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(id).first();
          u = await refreshValue(env, u, true);
          return json({ token, user: { ...pub(u), ranked: await rankedInfo(env, u.id) } });
        }

        case "/me": {
          let u = await auth(req, env);
          if (!u) return err("auth", 401);
          u = await refreshValue(env, u);
          return json({ ...pub(u), ranked: await rankedInfo(env, u.id) });
        }

        case "/ranked/start": {
          const u = await auth(req, env);
          if (!u) return err("auth", 401);
          const d = await data(env);
          await env.DB.prepare("UPDATE runs SET done=1 WHERE uid=? AND done=0").bind(u.id).run();
          const q = newQuestion(d.items, 0, []), id = crypto.randomUUID();
          await env.DB.prepare("INSERT INTO runs (id, uid, score, lives, n, item, line, up, asked, done, created, seen) VALUES (?,?,0,?,0,?,?,?,?,0,?,?)")
            .bind(id, u.id, LIVES, q.it.id, q.line, q.up, Date.now(), now(), String(q.it.id)).run();
          return json({ run: id, score: 0, lives: LIVES, n: 0, q: qOut(q), info: await rankedInfo(env, u.id) });
        }

        case "/ranked/answer": {
          const u = await auth(req, env);
          if (!u) return err("auth", 401);
          const run = await env.DB.prepare("SELECT * FROM runs WHERE id=? AND uid=?").bind(String(body.run || ""), u.id).first();
          if (!run || run.done) return err("no_run");
          const d = await data(env);
          const took = Date.now() - run.asked, late = took > LIMIT_MS + GRACE_MS;
          const pick = body.pick === 1 || body.pick === 0 ? body.pick : -1;
          const ok = !late && pick === run.up;
          // 10 for a right answer, up to 5 more for answering fast
          const gained = ok ? 10 + Math.max(0, 5 - Math.floor(took / 1000)) : 0;
          const score = run.score + gained, lives = run.lives - (ok ? 0 : 1), n = run.n + 1, done = lives <= 0;
          const item = d.items.find((x) => x.id === run.item);
          let next = null, seen = String(run.seen || "").split(",").map(Number).slice(-60);
          if (!done) { next = newQuestion(d.items, n, seen); seen.push(next.it.id); }
          await env.DB.prepare("UPDATE runs SET score=?, lives=?, n=?, item=?, line=?, up=?, asked=?, done=?, seen=? WHERE id=?")
            .bind(score, lives, n, next?.it.id ?? run.item, next?.line ?? run.line, next?.up ?? run.up, Date.now(), done ? 1 : 0, seen.join(","), run.id).run();
          if (gained) {
            const w = weekOf();
            await env.DB.prepare(`INSERT INTO ranked (uid, week, score, at) VALUES (?,?,?,?)
              ON CONFLICT(uid, week) DO UPDATE SET score=excluded.score, at=excluded.at WHERE excluded.score > ranked.score`).bind(u.id, w.key, score, now()).run();
          }
          return json({
            ok, late, pick, value: item?.v ?? null, rap: item?.r ?? null, up: run.up, gained, score, lives, n, done,
            q: next ? qOut(next) : null, info: done || gained ? await rankedInfo(env, u.id) : undefined,
          });
        }

        case "/vote": {
          if (req.method === "POST") {
            const st = await voteState(req, env), p = Number(body.p);
            if (!st.options.some((g) => g.p === p)) return err("bad_option");
            const me = await voterId(req, env, st.day);
            await env.DB.prepare("INSERT INTO votes (day, voter, place) VALUES (?,?,?) ON CONFLICT(day, voter) DO UPDATE SET place=excluded.place").bind(st.day, me, p).run();
          }
          return json(await voteState(req, env));
        }

        case "/logout": {
          const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
          if (t) await env.DB.prepare("DELETE FROM tokens WHERE token=?").bind(t).run();
          return json({ ok: true });
        }

        case "/values": {
          const L = await live();
          if (!L) return err("no_values", 503);
          return new Response(JSON.stringify(L), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300", ...CORS } });
        }
        case "/board": {
          // one board: this week's best ranked runs
          const w = weekOf();
          const { results } = await env.DB.prepare(
            `SELECT u.id, u.name, u.display, u.avatar, r.score FROM ranked r JOIN users u ON u.id=r.uid
             WHERE r.week=? ORDER BY r.score DESC, r.at ASC LIMIT 100`).bind(w.key).all();
          return new Response(JSON.stringify({ week: w.key, ends: w.ends, rows: results }), {
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS },
          });
        }
      }
      return err("not_found", 404);
    } catch (e) {
      console.error(e);
      return json({ error: "server", detail: String(e.message || e).slice(0, 200) }, 502);
    }
  },

  // Every 30 minutes: refresh inventory values and avatars of the users checked longest ago.
  async scheduled(_ev, env) {
    const { results } = await env.DB.prepare("SELECT * FROM users ORDER BY COALESCE(value_at,0) ASC LIMIT 40").all();
    for (const u of results) { await refreshValue(env, u, true); await new Promise((r) => setTimeout(r, 1500)); }
    await env.DB.prepare("DELETE FROM pending WHERE created < ?").bind(now() - 86400).run();
    await env.DB.prepare("DELETE FROM runs WHERE created < ?").bind(now() - 86400).run();
  },
};
