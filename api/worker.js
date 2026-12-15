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

const pub = (u) => ({ id: u.id, name: u.name, display: u.display, avatar: u.avatar, points: u.points, og: u.og, value: u.value, rap: u.rap, private: !!u.private });

async function ranks(env, u) {
  const total = (await env.DB.prepare("SELECT COUNT(*) n FROM users").first()).n;
  const p = (await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE points > ?").bind(u.points).first()).n + 1;
  return { points: p, total };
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
          return json({ token, user: { ...pub(u), ranks: await ranks(env, u) } });
        }

        case "/me": {
          let u = await auth(req, env);
          if (!u) return err("auth", 401);
          u = await refreshValue(env, u);
          return json({ ...pub(u), ranks: await ranks(env, u) });
        }

        case "/score": {
          const u = await auth(req, env);
          if (!u) return err("auth", 401);
          // Points come from the browser, so cap how fast they can grow: about 1 point a second, at most 100 per call.
          const add = Math.max(0, Math.min(100, Math.floor(Number(body.add) || 0)));
          const since = u.last_score ? now() - u.last_score : 60;
          const ok = Math.min(add, Math.max(5, since));
          await env.DB.prepare("UPDATE users SET points=points+?, last_score=? WHERE id=?").bind(ok, now(), u.id).run();
          return json({ points: u.points + ok });
        }

        case "/og": {
          const u = await auth(req, env);
          if (!u) return err("auth", 401);
          const pct = Math.max(0, Math.min(100, Math.round(Number(body.pct) || 0)));
          await env.DB.prepare("UPDATE users SET og=MAX(COALESCE(og,0),?) WHERE id=?").bind(pct, u.id).run();
          return json({ og: Math.max(u.og || 0, pct) });
        }

        case "/logout": {
          const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
          if (t) await env.DB.prepare("DELETE FROM tokens WHERE token=?").bind(t).run();
          return json({ ok: true });
        }

        case "/board": {
          const col = { points: "points", value: "value", og: "og" }[url.searchParams.get("by")] || "points";
          const { results } = await env.DB.prepare(
            `SELECT id, name, display, avatar, ${col} AS score FROM users WHERE ${col} IS NOT NULL AND ${col} > 0 ORDER BY ${col} DESC LIMIT 100`).all();
          return new Response(JSON.stringify({ by: col, rows: results }), {
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=30", ...CORS },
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
  },
};
