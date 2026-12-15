// Runs worker.js on this computer for testing, with a local SQLite file standing in for D1.
//   node api/dev-server.mjs            -> http://localhost:8787
//   DEV_SKIP_VERIFY=1 node api/dev-server.mjs   (accept any costume, for testing the rest)
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "./worker.js";

const db = new DatabaseSync(process.env.DEV_DB || ":memory:");
db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
const D1 = {
  prepare(sql) {
    let args = [];
    const st = {
      bind(...a) { args = a; return st; },
      async first() { return db.prepare(sql).get(...args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
      async run() { db.prepare(sql).run(...args); return { success: true }; },
    };
    return st;
  },
};
const env = { DB: D1, DEV_SKIP_VERIFY: process.env.DEV_SKIP_VERIFY || "", DATA_LOCAL: JSON.parse(readFileSync(new URL("../data.json", import.meta.url), "utf8")) };

http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const r = await worker.fetch(new Request("http://localhost:8787" + req.url, { method: req.method, headers: req.headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : body }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(8787, () => console.log("API on http://localhost:8787"));
