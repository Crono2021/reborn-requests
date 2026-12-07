// End-to-end over HTTP against a local fake of the TMDB API (nothing is sent
// to TMDB). Run with `npm test`.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { createApp } from "../src/app.ts";
import { NEW_PER_DAY, Store } from "../src/db.ts";
import { Tmdb } from "../src/tmdb.ts";

const PW = "test-admin-password-123";
/** Fake v3 key accepted by the fake server (not a real key). */
const KEY = "0123456789abcdef0123456789abcdef";
const calls: string[] = [];

function fakeTmdb(): Server {
  return createServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    calls.push(u.pathname);
    const json = (status: number, v: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (u.searchParams.get("api_key") !== KEY) return json(401, {});
    const q = (u.searchParams.get("query") ?? "").toLowerCase();
    switch (u.pathname) {
      case "/3/search/movie":
        return json(200, {
          results: q.includes("blade")
            ? [
                { id: 78, title: "Blade Runner", release_date: "1982-06-25", poster_path: "/abc.jpg" },
                { id: 335984, title: "Blade Runner 2049", release_date: "2017-10-04", poster_path: "https://evil.example/x.jpg" },
                { id: 0, title: "sin id" },
              ]
            : [],
        });
      case "/3/search/tv":
        return json(200, { results: [{ id: 1399, name: "Juego de tronos", first_air_date: "2011-04-17" }] });
      case "/3/movie/78":
        return json(200, { title: "Blade Runner", release_date: "1982-06-25", poster_path: "/abc.jpg" });
      case "/3/movie/335984":
        return json(200, { title: "Blade Runner 2049", release_date: "2017-10-04" });
      case "/3/tv/1399":
        return json(200, { name: "Juego de tronos", first_air_date: "2011-04-17" });
      default:
        if (/^\/3\/movie\/\d+$/.test(u.pathname) && Number(u.pathname.split("/")[3]) >= 1000 && Number(u.pathname.split("/")[3]) < 2000) {
          return json(200, { title: `Película ${u.pathname.split("/")[3]}` });
        }
        return json(404, {});
    }
  });
}

const listen = (s: Server) =>
  new Promise<string>((ok) => s.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

interface Env {
  base: string;
  server: Server;
  store: Store;
  dir: string;
}

async function start(withKey: boolean, tmdbBase: string): Promise<Env> {
  const dir = mkdtempSync(join(tmpdir(), "reborn-requests-"));
  const store = new Store(join(dir, "t.db"));
  const tmdb = new Tmdb({ apiKey: withKey ? KEY : null, apiBase: `${tmdbBase}/3`, language: "es-ES", timeoutMs: 2000 });
  const server = createApp({ adminPassword: PW, trustProxy: false, publicDir: join(import.meta.dirname, "..", "public") }, store, tmdb);
  return { base: await listen(server), server, store, dir };
}

async function stop(e: Env) {
  await new Promise((ok) => e.server.close(ok));
  e.store.close();
  rmSync(e.dir, { recursive: true, force: true });
}

async function req(base: string, method: string, path: string, opts: { auth?: string; body?: unknown } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: {
      ...(opts.auth ? { authorization: `Bearer ${opts.auth}` } : {}),
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, headers: r.headers };
}

async function adminSession(base: string) {
  const r = await req(base, "POST", "/api/admin/login", { body: { password: PW } });
  assert.equal(r.status, 200);
  return r.body.session as string;
}

async function newToken(base: string, admin: string, label: string) {
  const r = await req(base, "POST", "/api/admin/tokens", { auth: admin, body: { label } });
  assert.equal(r.status, 201);
  assert.match(r.body.token, /^rq_/);
  return r.body as { id: number; token: string };
}

let fake: Server;
let fakeBase: string;
before(async () => {
  fake = fakeTmdb();
  fakeBase = await listen(fake);
});
after(() => new Promise((ok) => fake.close(ok)));

describe("with TMDB", () => {
  let e: Env;
  before(async () => (e = await start(true, fakeBase)));
  after(() => stop(e));

  test("pages are served with a strict CSP", async () => {
    for (const p of ["/", "/admin", "/app.js", "/admin.js", "/common.js", "/style.css"]) {
      const r = await fetch(e.base + p);
      assert.equal(r.status, 200, p);
      assert.match(r.headers.get("content-security-policy")!, /script-src 'self'/);
    }
    assert.equal((await fetch(`${e.base}/../src/db.ts`)).status, 404);
  });

  test("everything needs a valid token or admin session", async () => {
    for (const [m, p] of [
      ["GET", "/api/me"],
      ["GET", "/api/requests"],
      ["GET", "/api/search?type=movie&q=blade"],
      ["GET", "/api/admin/requests"],
      ["GET", "/api/admin/tokens"],
    ] as const) {
      assert.equal((await req(e.base, m, p, { auth: "rq_nope" })).status, 401, p);
    }
    assert.equal((await req(e.base, "POST", "/api/admin/login", { body: { password: "wrong" } })).status, 401);
  });

  test("search, request, vote and decide", async () => {
    const admin = await adminSession(e.base);
    const ana = await newToken(e.base, admin, "Ana");
    const luis = await newToken(e.base, admin, "Luis");

    const me = await req(e.base, "GET", "/api/me", { auth: ana.token });
    assert.deepEqual(me.body, { label: "Ana", search: true });

    const s = await req(e.base, "GET", "/api/search?type=movie&q=Blade", { auth: ana.token });
    assert.equal(s.status, 200);
    assert.equal(s.body.results.length, 2, "results without an id are dropped");
    assert.equal(s.body.results[0].poster, "https://image.tmdb.org/t/p/w342/abc.jpg");
    assert.equal(s.body.results[1].poster, null, "unsafe poster dropped");
    assert.equal(s.body.results[0].status, null);
    await req(e.base, "GET", "/api/search?type=movie&q=blade", { auth: ana.token });
    assert.equal(calls.filter((c) => c === "/3/search/movie").length, 1, "second search from the cache");
    assert.equal((await req(e.base, "GET", "/api/search?type=movie&q=a", { auth: ana.token })).status, 400);
    assert.equal((await req(e.base, "GET", "/api/search?type=book&q=blade", { auth: ana.token })).status, 400);

    const a = await req(e.base, "POST", "/api/requests", { auth: ana.token, body: { type: "movie", tmdb_id: 78 } });
    assert.equal(a.status, 201);
    assert.equal(a.body.request.title, "Blade Runner");
    assert.equal(a.body.request.year, 1982);
    assert.equal(a.body.request.created_by, "Ana");
    assert.equal(a.body.request.votes, 1);
    const id = a.body.request.id;
    // asking again: no new row, no second vote
    const again = await req(e.base, "POST", "/api/requests", { auth: ana.token, body: { type: "movie", tmdb_id: 78 } });
    assert.equal(again.status, 200);
    assert.equal(again.body.counted, false);
    assert.equal(again.body.request.votes, 1);
    // another collaborator adds a vote, without a TMDB lookup
    const before = calls.filter((c) => c === "/3/movie/78").length;
    const v = await req(e.base, "POST", "/api/requests", { auth: luis.token, body: { type: "movie", tmdb_id: 78 } });
    assert.equal(v.body.counted, true);
    assert.equal(v.body.request.votes, 2);
    assert.equal(calls.filter((c) => c === "/3/movie/78").length, before);

    // invalid input
    assert.equal((await req(e.base, "POST", "/api/requests", { auth: ana.token, body: { type: "movie", tmdb_id: 4242 } })).body.code, "not_on_tmdb");
    assert.equal((await req(e.base, "POST", "/api/requests", { auth: ana.token, body: { type: "movie", tmdb_id: 78, season: 1 } })).status, 400);
    assert.equal((await req(e.base, "POST", "/api/requests", { auth: ana.token, body: { type: "movie", tmdb_id: -1 } })).status, 400);
    assert.equal((await req(e.base, "POST", "/api/requests", { auth: ana.token, body: { type: "series", tmdb_id: 1399, season: 501 } })).status, 400);
    const bad = await fetch(`${e.base}/api/requests`, { method: "POST", headers: { authorization: `Bearer ${ana.token}` }, body: "x" });
    assert.equal(bad.status, 415);

    // a season and the whole series are different requests
    const s2 = await req(e.base, "POST", "/api/requests", { auth: ana.token, body: { type: "series", tmdb_id: 1399, season: 2 } });
    assert.equal(s2.status, 201);
    assert.equal(s2.body.request.season, 2);
    assert.equal(s2.body.request.title, "Juego de tronos");

    // search shows what is requested and whether I voted
    const marks = await req(e.base, "GET", "/api/search?type=movie&q=blade", { auth: luis.token });
    assert.equal(marks.body.results[0].status, "pending");
    assert.equal(marks.body.results[0].voted, true);

    const open = await req(e.base, "GET", "/api/requests", { auth: luis.token });
    assert.equal(open.body.total, 2);
    assert.equal(open.body.items[0].id, id, "most voted first");
    assert.equal(open.body.items[0].voted, true);

    // admin decides
    const list = await req(e.base, "GET", "/api/admin/requests?status=pending", { auth: admin });
    assert.equal(list.body.pending, 2);
    assert.equal((await req(e.base, "POST", `/api/admin/requests/${id}`, { auth: admin, body: { status: "done", note: " En el catálogo " } })).status, 204);
    assert.equal((await req(e.base, "POST", `/api/admin/requests/${id}`, { auth: admin, body: { status: "nope" } })).status, 400);
    assert.equal((await req(e.base, "POST", "/api/admin/requests/9999", { auth: admin, body: { status: "done" } })).status, 404);
    const done = await req(e.base, "GET", "/api/requests?status=done", { auth: ana.token });
    assert.equal(done.body.items[0].note, "En el catálogo");
    assert.equal((await req(e.base, "GET", "/api/requests", { auth: ana.token })).body.total, 1);
    // closed requests take no votes
    const closed = await req(e.base, "POST", "/api/requests", { auth: (await newToken(e.base, admin, "Eva")).token, body: { type: "movie", tmdb_id: 78 } });
    assert.equal(closed.body.counted, false);
    assert.equal(closed.body.request.status, "done");

    assert.equal((await req(e.base, "DELETE", `/api/admin/requests/${s2.body.request.id}`, { auth: admin })).status, 204);
    assert.equal((await req(e.base, "DELETE", `/api/admin/requests/${s2.body.request.id}`, { auth: admin })).status, 404);

    // revoked tokens stop working; tokens list never has the secret
    const tokens = await req(e.base, "GET", "/api/admin/tokens", { auth: admin });
    assert.ok(!JSON.stringify(tokens.body).includes(ana.token));
    assert.equal((await req(e.base, "POST", `/api/admin/tokens/${ana.id}/revoke`, { auth: admin })).status, 204);
    assert.equal((await req(e.base, "GET", "/api/me", { auth: ana.token })).status, 401);

    // logout ends the admin session
    assert.equal((await req(e.base, "POST", "/api/admin/logout", { auth: admin })).status, 204);
    assert.equal((await req(e.base, "GET", "/api/admin/tokens", { auth: admin })).status, 401);
  });

  test("new requests per collaborator and day are limited", async () => {
    const admin = await adminSession(e.base);
    const t = await newToken(e.base, admin, "Limitado");
    for (let i = 0; i < NEW_PER_DAY; i++) {
      const r = await req(e.base, "POST", "/api/requests", { auth: t.token, body: { type: "movie", tmdb_id: 1000 + i } });
      assert.equal(r.status, 201, `request ${i}`);
    }
    const r = await req(e.base, "POST", "/api/requests", { auth: t.token, body: { type: "movie", tmdb_id: 1500 } });
    assert.equal(r.status, 429);
    // voting on someone else's request still works
    const other = await newToken(e.base, admin, "Otro");
    assert.equal((await req(e.base, "POST", "/api/requests", { auth: other.token, body: { type: "movie", tmdb_id: 1600 } })).status, 201);
    const v = await req(e.base, "POST", "/api/requests", { auth: t.token, body: { type: "movie", tmdb_id: 1600 } });
    assert.equal(v.status, 200);
    assert.equal(v.body.counted, true);
    assert.equal(v.body.request.votes, 2);
  });
});

describe("without TMDB", () => {
  let e: Env;
  before(async () => (e = await start(false, fakeBase)));
  after(() => stop(e));

  test("requests go by id and search is off", async () => {
    const n = calls.length;
    const admin = await adminSession(e.base);
    const t = await newToken(e.base, admin, "Sin clave");
    assert.equal((await req(e.base, "GET", "/api/me", { auth: t.token })).body.search, false);
    assert.equal((await req(e.base, "GET", "/api/search?type=movie&q=blade", { auth: t.token })).body.code, "no_search");
    const r = await req(e.base, "POST", "/api/requests", { auth: t.token, body: { type: "series", tmdb_id: 1399 } });
    assert.equal(r.status, 201);
    assert.equal(r.body.request.title, null);
    assert.equal(calls.length, n, "no TMDB calls");
  });

  test("failed logins are throttled per address", async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await req(e.base, "POST", "/api/admin/login", { body: { password: "nope" } })).status;
    assert.equal(last, 429);
    assert.equal((await req(e.base, "POST", "/api/admin/login", { body: { password: PW } })).status, 429);
  });
});
