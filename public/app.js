// Collaborators' page: token login, TMDB search (or a pasted link), requests and votes.
import { ApiError, call, chip, el, notice, poster, statusChip, titleOf, tmdbLink, what } from "./common.js";

const KEY = "reborn.requests.token";
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem(KEY) ?? "";
let kind = "movie";
let listKind = "open";
let canSearch = false;
let lastQuery = "";

const ERRORS = {
  rate_limited: "Has llegado al límite por ahora. Inténtalo más tarde.",
  not_on_tmdb: "Ese título no está en TMDB.",
  busy: "Hay mucha gente buscando; inténtalo en unos segundos.",
  no_search: "La búsqueda por título no está disponible.",
};
const errText = (e) => (e instanceof ApiError ? (ERRORS[e.code] ?? e.message) : "No se pudo completar. Inténtalo más tarde.");

const api = (method, path, body) =>
  call(method, path, { auth: token, body }).catch((e) => {
    if (e instanceof ApiError && e.status === 401) logout();
    throw e;
  });

function logout() {
  token = "";
  localStorage.removeItem(KEY);
  show(false);
}

function show(loggedIn) {
  $("login").classList.toggle("hidden", loggedIn);
  $("app").classList.toggle("hidden", !loggedIn);
  $("logout").classList.toggle("hidden", !loggedIn);
  if (!loggedIn) $("who").textContent = "";
}

async function start() {
  if (!token) return show(false);
  try {
    const me = await call("GET", "/api/me", { auth: token });
    $("who").textContent = me.label;
    canSearch = me.search;
    $("search-form").classList.toggle("hidden", !canSearch);
    $("link-form").classList.toggle("hidden", canSearch);
    show(true);
    loadList();
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 429)) {
      notice($("login-msg"), e.status === 401 ? "Token no válido o revocado." : ERRORS.rate_limited, false);
      logout();
    } else {
      notice($("login-msg"), "No se pudo conectar. Inténtalo más tarde.", false);
      show(false);
    }
  }
}

function typedSeason() {
  const v = $("season").value.trim();
  return kind === "series" && v !== "" ? Number(v) : null;
}

async function ask(k, id, season, button) {
  if (button) button.disabled = true;
  try {
    const r = await api("POST", "/api/requests", { type: k, tmdb_id: id, season });
    const text = r.created
      ? "¡Petición enviada!"
      : r.counted
        ? "Voto añadido."
        : r.request.status === "done"
          ? "Ya está disponible."
          : r.request.status === "rejected"
            ? "Esa petición no se aceptó."
            : "Ya la habías pedido.";
    notice($("msg"), text, true);
    if (canSearch && lastQuery) await search(lastQuery, false);
    loadList();
  } catch (e) {
    notice($("msg"), errText(e), false);
  } finally {
    if (button) button.disabled = false;
  }
}

function hitAction(h) {
  if (h.status === "done") return chip("Disponible", "good");
  if (h.status === "rejected") return chip("No aceptada", "bad");
  const season = typedSeason();
  if (h.voted && season === null) return chip("Ya votada", "info");
  const label = season !== null ? `Pedir T${season}` : h.status ? "Votar" : "Pedir";
  const b = el("button", { type: "button", class: h.status && season === null ? "outline" : "" }, label);
  b.addEventListener("click", () => ask(kind, h.tmdb_id, typedSeason(), b));
  return b;
}

async function search(q, clear = true) {
  if (clear) notice($("msg"), "");
  try {
    const r = await api("GET", `/api/search?${new URLSearchParams({ type: kind, q })}`);
    lastQuery = q;
    $("results").replaceChildren(
      ...(r.results.length === 0
        ? [el("p", { class: "muted" }, "Sin resultados.")]
        : r.results.map((h) =>
            el(
              "div",
              { class: "hit" },
              poster(h.poster),
              el("div", { class: "t" }, h.title, h.year ? el("span", { class: "muted" }, ` (${h.year})`) : null),
              el("div", { class: "actions" }, hitAction(h)),
            ),
          )),
    );
  } catch (e) {
    notice($("msg"), errText(e), false);
  }
}

async function loadList() {
  try {
    const r = await api("GET", `/api/requests?status=${listKind}`);
    $("list").replaceChildren(
      ...(r.items.length === 0
        ? [el("li", { class: "muted" }, listKind === "done" ? "Todavía no hay nada disponible." : "Todavía no hay peticiones.")]
        : r.items.map((x) => {
            const vote =
              x.status === "pending" || x.status === "approved"
                ? el("button", { type: "button", class: "outline", disabled: x.voted, title: x.voted ? "Ya la votaste" : "Votar" }, `▲ ${x.votes}`)
                : chip(`▲ ${x.votes}`);
            if (vote.tagName === "BUTTON" && !x.voted) vote.addEventListener("click", () => ask(x.type, x.tmdb_id, x.season, vote));
            return el(
              "li",
              {},
              poster(x.poster, true),
              el(
                "div",
                { class: "info" },
                el("div", { class: "t" }, titleOf(x)),
                el(
                  "div",
                  { class: "muted small" },
                  what(x),
                  x.created_by ? ` · pedida por ${x.created_by}` : "",
                  " · ",
                  tmdbLink(x),
                ),
                x.note ? el("div", { class: "small" }, x.note) : null,
              ),
              statusChip(x.status),
              vote,
            );
          })),
    );
  } catch (e) {
    $("list").replaceChildren(el("li", { class: "muted" }, errText(e)));
  }
}

/** A TMDB id from a pasted link (themoviedb.org/movie/78-…, /tv/1399) or a bare number. */
function parseTmdb(text) {
  const t = text.trim();
  const m = t.match(/themoviedb\.org\/(movie|tv)\/(\d+)/i);
  if (m) return { kind: m[1].toLowerCase() === "tv" ? "series" : "movie", id: Number(m[2]) };
  if (/^\d{1,8}$/.test(t) && Number(t) > 0) return { kind: null, id: Number(t) };
  return null;
}

$("login-form").addEventListener("submit", (e) => {
  e.preventDefault();
  token = $("token").value.trim();
  $("token").value = "";
  localStorage.setItem(KEY, token);
  notice($("login-msg"), "");
  start();
});
$("logout").addEventListener("click", logout);
for (const b of document.querySelectorAll("[data-kind]")) {
  b.addEventListener("click", () => {
    kind = b.dataset.kind;
    for (const o of document.querySelectorAll("[data-kind]")) o.setAttribute("aria-pressed", String(o === b));
    $("season-box").classList.toggle("hidden", kind !== "series");
    $("season").value = "";
    $("results").replaceChildren();
    lastQuery = "";
    notice($("msg"), "");
  });
}
for (const b of document.querySelectorAll("[data-list]")) {
  b.addEventListener("click", () => {
    listKind = b.dataset.list;
    for (const o of document.querySelectorAll("[data-list]")) o.setAttribute("aria-pressed", String(o === b));
    loadList();
  });
}
$("season").addEventListener("input", () => {
  $("season").value = $("season").value.replace(/\D/g, "").slice(0, 3);
  if (lastQuery) search(lastQuery, false);
});
$("search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("q").value.trim();
  if (q.length >= 2) search(q);
});
$("link-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const p = parseTmdb($("link").value);
  if (!p) return notice($("msg"), "No es un enlace ni un id de TMDB válido.", false);
  const k = p.kind ?? kind;
  ask(k, p.id, k === "series" ? typedSeason() : null).then(() => ($("link").value = ""));
});

start();
