// SQLite storage (node:sqlite). Only what the request web needs: collaborator
// tokens (hashed), requests and votes. No IP address is ever stored.
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export type Kind = "movie" | "series";
export type Status = "pending" | "approved" | "rejected" | "done";
export const STATUSES: readonly Status[] = ["pending", "approved", "rejected", "done"];

/** Stored in `season` for a film or a whole series. */
const WHOLE = -1;
/** Requests waiting for a decision; past it new titles are refused. */
export const MAX_PENDING = 2000;
/** New titles per collaborator and 24 h (votes on existing ones are free). */
export const NEW_PER_DAY = 10;
export const MAX_LABEL = 40;
export const MAX_NOTE = 300;

const MIGRATIONS = [
  `CREATE TABLE tokens (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     label TEXT NOT NULL,
     hash TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL,
     last_used_at INTEGER,
     revoked INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE requests (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     kind TEXT NOT NULL CHECK (kind IN ('movie','series')),
     tmdb_id INTEGER NOT NULL CHECK (tmdb_id > 0),
     season INTEGER NOT NULL DEFAULT -1,
     status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','done')),
     title TEXT,
     year INTEGER,
     poster_path TEXT,
     note TEXT,
     created_by INTEGER REFERENCES tokens(id) ON DELETE SET NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     UNIQUE (kind, tmdb_id, season)
   );
   CREATE INDEX requests_status ON requests(status);
   CREATE INDEX requests_creator ON requests(created_by, created_at);
   CREATE TABLE votes (
     request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
     token_id INTEGER NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (request_id, token_id)
   );`,
];

export const now = () => Math.floor(Date.now() / 1000);
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export class InvalidError extends Error {}
export class NotFoundError extends Error {}

export interface Info {
  title: string | null;
  year: number | null;
  poster_path: string | null;
}

export interface RequestRow {
  id: number;
  kind: Kind;
  tmdb_id: number;
  season: number | null;
  status: Status;
  title: string | null;
  year: number | null;
  poster_path: string | null;
  note: string | null;
  created_by: string | null;
  votes: number;
  voted: boolean;
  created_at: number;
  updated_at: number;
}

export interface TokenRow {
  id: number;
  label: string;
  created_at: number;
  last_used_at: number | null;
  revoked: boolean;
  requests: number;
}

const SELECT = `SELECT r.id, r.kind, r.tmdb_id, r.season, r.status, r.title, r.year, r.poster_path, r.note,
    t.label AS created_by, r.created_at, r.updated_at,
    (SELECT COUNT(*) FROM votes v WHERE v.request_id = r.id) AS votes,
    EXISTS (SELECT 1 FROM votes v WHERE v.request_id = r.id AND v.token_id = :me) AS voted
  FROM requests r LEFT JOIN tokens t ON t.id = r.created_by`;

function toRow(r: Record<string, unknown>): RequestRow {
  const season = Number(r.season);
  return {
    id: Number(r.id),
    kind: r.kind as Kind,
    tmdb_id: Number(r.tmdb_id),
    season: season === WHOLE ? null : season,
    status: r.status as Status,
    title: (r.title as string | null) ?? null,
    year: r.year == null ? null : Number(r.year),
    poster_path: (r.poster_path as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    created_by: (r.created_by as string | null) ?? null,
    votes: Number(r.votes),
    voted: Number(r.voted) === 1,
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
  };
}

/** Trims, drops control characters and bounds free text. */
export function cleanText(s: unknown, max: number): string | null {
  if (typeof s !== "string") return null;
  const t = [...s.replace(/\p{Cc}/gu, "")].slice(0, max).join("").trim();
  return t || null;
}

export class Store {
  db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    const v = Number((this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    for (let i = v; i < MIGRATIONS.length; i++) {
      this.db.exec("BEGIN");
      try {
        this.db.exec(MIGRATIONS[i]!);
        this.db.exec(`PRAGMA user_version = ${i + 1}`);
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    }
  }

  close() {
    this.db.close();
  }

  // ───────── tokens ─────────

  /** Creates a collaborator token; the clear token is returned only here. */
  createToken(label: string): { id: number; token: string } {
    const l = cleanText(label, MAX_LABEL);
    if (!l) throw new InvalidError("label required");
    const token = `rq_${randomBytes(32).toString("base64url")}`;
    const r = this.db
      .prepare("INSERT INTO tokens (label, hash, created_at) VALUES (?, ?, ?)")
      .run(l, hashToken(token), now());
    return { id: Number(r.lastInsertRowid), token };
  }

  /** Token id and label for a valid, not revoked token (and marks it used). */
  authenticate(token: string): { id: number; label: string } | null {
    if (!token.startsWith("rq_") || token.length > 100) return null;
    const r = this.db
      .prepare("SELECT id, label FROM tokens WHERE hash = ? AND revoked = 0")
      .get(hashToken(token)) as { id: number; label: string } | undefined;
    if (!r) return null;
    this.db.prepare("UPDATE tokens SET last_used_at = ? WHERE id = ?").run(now(), r.id);
    return { id: Number(r.id), label: r.label };
  }

  listTokens(): TokenRow[] {
    return (
      this.db
        .prepare(
          `SELECT t.id, t.label, t.created_at, t.last_used_at, t.revoked,
             (SELECT COUNT(*) FROM requests r WHERE r.created_by = t.id) AS requests
           FROM tokens t ORDER BY t.revoked, t.id DESC`,
        )
        .all() as Record<string, unknown>[]
    ).map((r) => ({
      id: Number(r.id),
      label: String(r.label),
      created_at: Number(r.created_at),
      last_used_at: r.last_used_at == null ? null : Number(r.last_used_at),
      revoked: Number(r.revoked) === 1,
      requests: Number(r.requests),
    }));
  }

  revokeToken(id: number) {
    if (this.db.prepare("UPDATE tokens SET revoked = 1 WHERE id = ?").run(id).changes === 0) throw new NotFoundError();
  }

  // ───────── requests ─────────

  getRequest(id: number, me = 0): RequestRow | null {
    const r = this.db.prepare(`${SELECT} WHERE r.id = :id`).get({ id, me });
    return r ? toRow(r as Record<string, unknown>) : null;
  }

  findRequest(kind: Kind, tmdbId: number, season: number | null, me = 0): RequestRow | null {
    const r = this.db
      .prepare(`${SELECT} WHERE r.kind = :kind AND r.tmdb_id = :tmdb AND r.season = :season`)
      .get({ kind, tmdb: tmdbId, season: season ?? WHOLE, me });
    return r ? toRow(r as Record<string, unknown>) : null;
  }

  /**
   * Asks for a title, or adds the collaborator's vote to an existing request.
   * `counted` is false when it already had their vote, or is closed
   * (rejected or done), which takes no votes.
   */
  submit(
    me: number,
    kind: Kind,
    tmdbId: number,
    season: number | null,
    info: Info,
  ): { request: RequestRow; created: boolean; counted: boolean } {
    if (!Number.isInteger(tmdbId) || tmdbId <= 0 || tmdbId > 99_999_999) throw new InvalidError("invalid TMDB id");
    if (kind === "movie" && season !== null) throw new InvalidError("a film has no seasons");
    if (season !== null && (!Number.isInteger(season) || season < 0 || season > 500)) throw new InvalidError("invalid season");
    const t = now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.findRequest(kind, tmdbId, season, me);
      let id: number;
      let created = false;
      let counted = false;
      if (existing) {
        id = existing.id;
        if (!existing.voted && (existing.status === "pending" || existing.status === "approved")) {
          this.db.prepare("INSERT INTO votes (request_id, token_id, created_at) VALUES (?, ?, ?)").run(id, me, t);
          this.db
            .prepare(
              `UPDATE requests SET updated_at = ?, title = COALESCE(title, ?), year = COALESCE(year, ?),
                 poster_path = COALESCE(poster_path, ?) WHERE id = ?`,
            )
            .run(t, info.title, info.year, info.poster_path, id);
          counted = true;
        }
      } else {
        const pending = Number(
          (this.db.prepare("SELECT COUNT(*) AS n FROM requests WHERE status = 'pending'").get() as { n: number }).n,
        );
        if (pending >= MAX_PENDING) throw new InvalidError("too many requests waiting; try again later");
        const mine = Number(
          (
            this.db
              .prepare("SELECT COUNT(*) AS n FROM requests WHERE created_by = ? AND created_at > ?")
              .get(me, t - 86_400) as { n: number }
          ).n,
        );
        if (mine >= NEW_PER_DAY) throw new LimitError();
        const r = this.db
          .prepare(
            `INSERT INTO requests (kind, tmdb_id, season, title, year, poster_path, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(kind, tmdbId, season ?? WHOLE, info.title, info.year, info.poster_path, me, t, t);
        id = Number(r.lastInsertRowid);
        this.db.prepare("INSERT INTO votes (request_id, token_id, created_at) VALUES (?, ?, ?)").run(id, me, t);
        created = counted = true;
      }
      this.db.exec("COMMIT");
      return { request: this.getRequest(id, me)!, created, counted };
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Requests in the given statuses, most voted first. */
  listRequests(f: { statuses: Status[]; kind?: Kind; me?: number; limit?: number; offset?: number }): { items: RequestRow[]; total: number } {
    const statuses = f.statuses.filter((s) => STATUSES.includes(s));
    if (statuses.length === 0) return { items: [], total: 0 };
    const where = [`r.status IN (${statuses.map((s) => `'${s}'`).join(",")})`];
    if (f.kind) where.push(`r.kind = '${f.kind === "series" ? "series" : "movie"}'`);
    const w = where.join(" AND ");
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM requests r WHERE ${w}`).get() as { n: number }).n);
    const items = (
      this.db
        .prepare(`${SELECT} WHERE ${w} ORDER BY votes DESC, r.created_at DESC, r.id DESC LIMIT :limit OFFSET :offset`)
        .all({
          me: f.me ?? 0,
          limit: Math.min(Math.max(f.limit ?? 100, 0), 500),
          offset: Math.max(f.offset ?? 0, 0),
        }) as Record<string, unknown>[]
    ).map(toRow);
    return { items, total };
  }

  /** Request status of whole titles (for search results). */
  marks(kind: Kind, ids: number[], me: number): Map<number, { status: Status; voted: boolean }> {
    const out = new Map<number, { status: Status; voted: boolean }>();
    for (const id of ids) {
      const r = this.findRequest(kind, id, null, me);
      if (r) out.set(id, { status: r.status, voted: r.voted });
    }
    return out;
  }

  setStatus(id: number, status: Status, note: string | null | undefined) {
    if (!STATUSES.includes(status)) throw new InvalidError("unknown status");
    const n =
      note === undefined
        ? this.db.prepare("UPDATE requests SET status = ?, updated_at = ? WHERE id = ?").run(status, now(), id)
        : this.db
            .prepare("UPDATE requests SET status = ?, note = ?, updated_at = ? WHERE id = ?")
            .run(status, cleanText(note, MAX_NOTE), now(), id);
    if (n.changes === 0) throw new NotFoundError();
  }

  deleteRequest(id: number) {
    if (this.db.prepare("DELETE FROM requests WHERE id = ?").run(id).changes === 0) throw new NotFoundError();
  }

  pendingCount(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM requests WHERE status = 'pending'").get() as { n: number }).n);
  }
}

export class LimitError extends Error {}
