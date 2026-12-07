// Public page: anyone searches TMDB (or pastes a link), asks and votes.
// With a collaborator token, each request also gets Accept / Done / Reject.
import { ApiError, call, chip, el, notice, poster, statusChip, titleOf, tmdbLink, what } from "./common.js";

const TOKEN_KEY = "reborn.requests.token";
const NICK_KEY = "reborn.requests.nick";
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem(TOKEN_KEY) ?? "";
let me = null;
let kind = "movie";
let listKind = "open";
let lastQuery = "";

const ERRORS = {
  rate_limited: "Has llegado al límite por ahora. Inténtalo más tarde.",
  not_on_tmdb: "Ese título no está en TMDB.",
  busy: "Hay mucha gente buscando; inténtalo en unos segundos.",
  no_search: "La búsqueda por título no está disponible.",
};
const errText = (e) => (e instanceof ApiError ? (ERRORS[e.code] ?? e.message) : "No se pudo completar. Inténtalo más tarde.");

// ───── collaborator session ─────

function setCollaborator(m) {
  me = m;
  $("who").textContent = m ? `Colaborador: ${m.label}` : "";
  $("who").classList.toggle("hidden", !m);
  $("logout").classList.toggle("hidden", !m);
  $("collab").classList.toggle("hidden", !!m);
  $("tab-rejected").classList.toggle("hidden", !m);
  if (!m && listKind === "rejected") selectList("open");
}

function logout() {
  token = "";
  localStorage.removeItem(TOKEN_KEY);
  setCollaborator(null);
  loadList();
}

async function checkToken() {
  if (!token) return setCollaborator(null);
  try {
    setCollaborator(await call("GET", "/api/me", { auth: token }));
    $("login-msg").replaceChildren();
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 429)) {
      notice($("login-msg"), e.status === 401 ? "Token no válido o revocado." : ERRORS.rate_limited, false);
      $("collab").open = true;
      token = "";
      localStorage.removeItem(TOKEN_KEY);
    }
    setCollaborator(null);
  }
}

// ───── asking ─────

function typedSeason() {
  const v = $("season").value.trim();
  return kind === "series" && v !== "" ? Number(v) : null;
}

async function ask(k, id, season, button) {
  if (button) button.disabled = true;
  try {
    const nick = $("nick").value.trim();
    try {
      localStorage.setItem(NICK_KEY, nick);
    } catch {
      /* ignore */
    }
    const r = await call("POST", "/api/requests", { body: { type: k, tmdb_id: id, season, nick: nick || undefined } });
    const s = r.request.status;
    const text = r.created
      ? "¡Petición enviada!"
      : s === "done"
        ? "Ya está hecha."
        : s === "rejected"
          ? "Esa petición no se aceptó."
          : r.counted
            ? "Voto añadido."
            : "Ya la habías votado hoy.";
    notice($("msg"), text, true);
    if (lastQuery) await search(lastQuery, false);
    loadList();
    return true;
  } catch (e) {
    notice($("msg"), errText(e), false);
    return false;
  } finally {
    if (button) button.disabled = false;
  }
}

function hitAction(h) {
  if (h.status === "done") return chip("Hecha", "good");
  if (h.status === "rejected") return chip("No aceptada", "bad");
  const season = typedSeason();
  const label = season !== null ? `Pedir T${season}` : h.status ? "Votar" : "Pedir";
  const b = el("button", { type: "button", class: h.status && season === null ? "outline" : "" }, label);
  b.addEventListener("click", () => ask(kind, h.tmdb_id, typedSeason(), b));
  return b;
}

async function search(q, clear = true) {
  if (clear) notice($("msg"), "");
  try {
    const r = await call("GET", `/api/search?${new URLSearchParams({ type: kind, q })}`);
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
              h.status && h.status !== "done" && h.status !== "rejected" ? statusChip(h.status) : null,
              el("div", { class: "actions" }, hitAction(h)),
            ),
          )),
    );
  } catch (e) {
    notice($("msg"), errText(e), false);
  }
}

// ───── list ─────

const DECISIONS = [
  ["approved", "Aceptar", ""],
  ["done", "Hecha", "outline"],
  ["rejected", "Rechazar", "outline"],
  ["pending", "A pendiente", "secondary"],
];

async function decide(x, status) {
  let note;
  if (status === "done" || status === "rejected") {
    const n = prompt(status === "done" ? "Nota para quien lo pidió (opcional):" : "Motivo (opcional, se mostrará):", x.note ?? "");
    if (n === null) return;
    note = n;
  }
  try {
    await call("POST", `/api/requests/${x.id}/status`, { auth: token, body: note === undefined ? { status } : { status, note } });
    notice($("list-msg"), "");
    loadList();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) logout();
    notice($("list-msg"), errText(e), false);
  }
}

function item(x) {
  const open = x.status === "pending" || x.status === "approved";
  const vote = open ? el("button", { type: "button", class: "outline", title: "Votar" }, `▲ ${x.votes}`) : chip(`▲ ${x.votes}`);
  if (open) vote.addEventListener("click", () => ask(x.type, x.tmdb_id, x.season, vote));
  const by = [x.nick ? `pedida por ${x.nick}` : null, x.handled_by && x.status !== "pending" ? `${x.status === "approved" ? "aceptada" : x.status === "done" ? "hecha" : "rechazada"} por ${x.handled_by}` : null].filter(Boolean);
  const actions = me
    ? el(
        "div",
        { class: "decide" },
        ...DECISIONS.filter(([s]) => s !== x.status).map(([s, label, cls]) => {
          const b = el("button", { type: "button", class: cls }, label);
          b.addEventListener("click", () => decide(x, s));
          return b;
        }),
      )
    : null;
  const name = x.title ?? `TMDB ${x.tmdb_id}`;
  return el(
    "div",
    { class: "hit" },
    el(
      "div",
      { class: "cover" },
      poster(x.poster, false, name),
      el("div", { class: "badge" }, statusChip(x.status)),
    ),
    el("div", { class: "t" }, titleOf(x)),
    el("div", { class: "muted small" }, what(x), ...by.map((b) => el("div", {}, b))),
    x.note ? el("div", { class: "small note" }, x.note) : null,
    el("div", { class: "actions" }, vote, el("span", { class: "small" }, tmdbLink(x))),
    actions,
  );
}

async function loadList() {
  try {
    const r = await call("GET", `/api/requests?status=${listKind}`);
    const empty = { open: "Todavía no hay peticiones.", done: "Todavía no hay nada hecho.", rejected: "No hay peticiones rechazadas." }[listKind];
    $("list").replaceChildren(...(r.items.length === 0 ? [el("p", { class: "muted" }, empty)] : r.items.map(item)));
  } catch (e) {
    $("list").replaceChildren(el("p", { class: "muted" }, errText(e)));
  }
}

function selectList(v) {
  listKind = v;
  for (const o of document.querySelectorAll("[data-list]")) o.setAttribute("aria-pressed", String(o.dataset.list === v));
  loadList();
}

/** A TMDB id from a pasted link (themoviedb.org/movie/78-…, /tv/1399) or a bare number. */
function parseTmdb(text) {
  const t = text.trim();
  const m = t.match(/themoviedb\.org\/(movie|tv)\/(\d+)/i);
  if (m) return { kind: m[1].toLowerCase() === "tv" ? "series" : "movie", id: Number(m[2]) };
  if (/^\d{1,8}$/.test(t) && Number(t) > 0) return { kind: null, id: Number(t) };
  return null;
}

// ───── wiring ─────

$("nick").value = localStorage.getItem(NICK_KEY) ?? "";
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  token = $("token").value.trim();
  $("token").value = "";
  localStorage.setItem(TOKEN_KEY, token);
  await checkToken();
  loadList();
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
for (const b of document.querySelectorAll("[data-list]")) b.addEventListener("click", () => selectList(b.dataset.list));
$("season").addEventListener("input", () => {
  $("season").value = $("season").value.replace(/\D/g, "").slice(0, 3);
  if (lastQuery) search(lastQuery, false);
});
$("search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("q").value.trim();
  if (q.length >= 2) search(q);
});
$("link-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const p = parseTmdb($("link").value);
  if (!p) return notice($("msg"), "No es un enlace ni un id de TMDB válido.", false);
  const k = p.kind ?? kind;
  if (await ask(k, p.id, k === "series" ? typedSeason() : null)) $("link").value = "";
});

call("GET", "/api/info")
  .then((i) => {
    $("search-form").classList.toggle("hidden", !i.search);
    $("link-form").classList.toggle("hidden", i.search);
  })
  .catch(() => $("link-form").classList.remove("hidden"));
checkToken().then(loadList);
