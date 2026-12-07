// Minimal TMDB client: title search and one title's details. Only talks to
// the configured API base (api.themoviedb.org by default).
import type { Info, Kind } from "./db.ts";
import { cleanText } from "./db.ts";

export interface TmdbConfig {
  apiKey: string | null;
  apiBase: string;
  language: string;
  timeoutMs: number;
}

export interface Hit {
  tmdb_id: number;
  title: string;
  original_title: string | null;
  year: number | null;
  poster_path: string | null;
}

export interface Season {
  season: number;
  name: string | null;
  episodes: number;
}

export class TmdbNotFound extends Error {}
export class TmdbFailed extends Error {}

const POSTER = /^\/[A-Za-z0-9_-]{1,90}\.(jpg|jpeg|png|webp)$/;
export const posterPath = (p: unknown) => (typeof p === "string" && POSTER.test(p) ? p : null);
export const posterUrl = (p: string | null) => (p && POSTER.test(p) ? `https://image.tmdb.org/t/p/w342${p}` : null);

function yearOf(d: unknown): number | null {
  if (typeof d !== "string") return null;
  const y = Number(d.slice(0, 4));
  return Number.isInteger(y) && y >= 1870 && y <= 2200 ? y : null;
}

export class Tmdb {
  cfg: TmdbConfig;

  constructor(cfg: TmdbConfig) {
    this.cfg = cfg;
  }

  get enabled() {
    return !!this.cfg.apiKey;
  }

  private async get(path: string, params: Record<string, string> = {}): Promise<Record<string, unknown>> {
    const key = this.cfg.apiKey;
    if (!key) throw new TmdbFailed("no TMDB key");
    const url = new URL(this.cfg.apiBase.replace(/\/$/, "") + path);
    url.searchParams.set("language", this.cfg.language);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const v4 = key.startsWith("eyJ");
    if (!v4) url.searchParams.set("api_key", key);
    let r: Response;
    try {
      r = await fetch(url, {
        headers: v4 ? { authorization: `Bearer ${key}`, accept: "application/json" } : { accept: "application/json" },
        signal: AbortSignal.timeout(this.cfg.timeoutMs),
        redirect: "error",
      });
    } catch {
      throw new TmdbFailed("network");
    }
    if (r.status === 404) throw new TmdbNotFound();
    if (!r.ok) throw new TmdbFailed(`HTTP ${r.status}`);
    return (await r.json()) as Record<string, unknown>;
  }

  async search(kind: Kind, q: string): Promise<Hit[]> {
    const v = await this.get(kind === "movie" ? "/search/movie" : "/search/tv", { query: q, include_adult: "false" });
    const [t, o, d] = kind === "movie" ? ["title", "original_title", "release_date"] : ["name", "original_name", "first_air_date"];
    const out: Hit[] = [];
    for (const it of Array.isArray(v.results) ? (v.results as Record<string, unknown>[]) : []) {
      const id = Number(it.id);
      const title = cleanText(it[t!], 200) ?? cleanText(it[o!], 200);
      if (!Number.isInteger(id) || id <= 0 || !title) continue;
      out.push({ tmdb_id: id, title, original_title: cleanText(it[o!], 200), year: yearOf(it[d!]), poster_path: posterPath(it.poster_path) });
      if (out.length >= 20) break;
    }
    return out;
  }

  /** Seasons of a series with their episode counts (specials, season 0, last). */
  async seasons(id: number): Promise<Season[]> {
    const v = await this.get(`/tv/${id}`);
    const out: Season[] = [];
    for (const it of Array.isArray(v.seasons) ? (v.seasons as Record<string, unknown>[]) : []) {
      const n = Number(it.season_number);
      const episodes = Number(it.episode_count);
      if (!Number.isInteger(n) || n < 0 || n > 500 || !Number.isInteger(episodes) || episodes < 0 || episodes > 5000) continue;
      out.push({ season: n, name: cleanText(it.name, 100), episodes });
      if (out.length >= 200) break;
    }
    return out.sort((a, b) => (a.season === 0 ? 1 : b.season === 0 ? -1 : a.season - b.season));
  }

  async details(kind: Kind, id: number): Promise<Info> {
    const v = await this.get(kind === "movie" ? `/movie/${id}` : `/tv/${id}`);
    return {
      title: cleanText(kind === "movie" ? (v.title ?? v.original_title) : (v.name ?? v.original_name), 200),
      year: yearOf(kind === "movie" ? v.release_date : v.first_air_date),
      poster_path: posterPath(v.poster_path),
    };
  }
}
