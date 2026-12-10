// @ts-check
/**
 * Observe's frame script: the first Tier-2 template in the app
 * (docs/ui-plugins.md, phase 1; docs/dev-observe.md for what it shows).
 * Runs inside the sandboxed frame with `window.inf` as its whole world: it
 * subscribes to the three reads the built-in manifest declares and paints
 * what the host pushes. No IPC, no window.infinitary, no fetch - and no
 * innerHTML: every string the sessions carry lands through textContent.
 *
 * Type-checked as JavaScript against the bridge's own types
 * (tsconfig.frames.json). This entry and the modules it imports are
 * bundled into the one classic script the frame is served, hash-pinned per
 * mount (`?frame-script`, scripts/frame-script.ts).
 *
 * @typedef {import("@shared/observe").ObserveSessionSummary} Session
 * @typedef {import("@shared/observe").ObserveSessionDetail} Detail
 * @typedef {import("@shared/observe").ObserveLive} Live
 * @typedef {import("@shared/personal/manifest").PersonalSnapshot} Mounts
 * @typedef {import("@shared/personal/manifest").PersonalExtensionView} Mount
 * @typedef {import("@shared/preferences").ShellPreferences} Preferences
 * @typedef {import("@shared/plugins/bridge").FrameBridgeApi} Bridge
 * @typedef {import("./turns.frame.js").TranscriptRow} TranscriptRow
 */
import { badge, el, modelChip, must } from "./dom.frame.js";
import { formatClock } from "./format.frame.js";
import { routingLine, threadsLine } from "./header.frame.js";
import { renderMounts } from "./mounts.frame.js";
import { transcriptRows, turnRow } from "./turns.frame.js";
import { modelUsage, recordedModelsLabel, requestsBlock, usageLine } from "./usage.frame.js";
import { windowRows } from "./windowRows.frame.js";

const bridge = /** @type {Bridge} */ (/** @type {any} */ (window).inf);
const FIRSTMATE_SESSION_ID = "firstmate";

/** @type {Record<Session["status"], string>} */
const statusTone = {
  streaming: "accent",
  idle: "ok",
  done: "ok",
  failed: "danger",
  cancelled: "neutral",
  interrupted: "warn",
  none: "outline",
};
/** @type {Record<Session["status"], string>} */
const statusLabel = {
  streaming: "streaming",
  idle: "idle",
  done: "done",
  failed: "failed",
  cancelled: "cancelled",
  interrupted: "interrupted",
  none: "no session",
};
/**
 * The main session carries the accent; crewmates are outlined.
 * Labels, group headings, and the role line all say the same word, so
 * nothing depends on colour alone.
 * @type {Record<Session["kind"], string>}
 */
const kindLabel = { orchestrator: "main", crewmate: "crewmate" };
/** @type {Record<Session["kind"], string>} */
const kindTone = { orchestrator: "accent", crewmate: "outline" };
/** @type {Record<Session["kind"], string | null>} */
const kindRole = {
  orchestrator:
    "The first mate you talk to. Captain turns, cards, spawns, and escalations land here.",
  crewmate: null,
};
/** @type {Record<Session["kind"], string | null>} */
const kindRoleShort = {
  orchestrator: "The session you talk to.",
  crewmate: null,
};
/** @type {Record<Session["kind"], string>} */
const groupLabel = { orchestrator: "Main", crewmate: "Crew" };
/**
 * The reviewers get a group of their own (delivery rigor phase 4). A
 * review task IS a crewmate session, but it reads a change instead of
 * making one and its row answers a different question - what the verdict
 * was - so listing it beside the builders buried it. Observe is the one
 * surface where the words "review" and "verdict" render at all.
 */
const REVIEW_GROUP_LABEL = "Review";

const listEl = must(document.querySelector("[data-observe-session-list]"));
const detailEl = must(document.querySelector("[data-observe-detail]"));
const errorEl = must(document.querySelector("[data-observe-error]"));

/** @type {Session[]} */
let sessions = [];
/**
 * Personal panels (talk-to-personalize Step 5): the panels the
 * captain asked for, as the core has them right now. They are NOT
 * sessions - a mount has no transcript and no turns - so they are a
 * group of their own with their facts on the row, and nothing here is
 * selectable. What it is for: seeing that the host-owned switch has them
 * all off, that one refused to compile, or that a server module is
 * running background work, without reading the core's log.
 * @type {Mount[]}
 */
let mounts = [];
/** Whether the captain's own panels run at all, and why not. @type {Preferences["panels"] | null} */
let panels = null;
let selectedId = FIRSTMATE_SESSION_ID;
/** @type {Detail | null} */
let detail = null;
/** @type {Live} */
let live = { id: selectedId, text: "", tools: [] };
/** @type {string | null} */
let loadError = null;
/** @type {{ unsubscribe: () => Promise<void> } | null} */
let detailSub = null;
/** @type {{ unsubscribe: () => Promise<void> } | null} */
let liveSub = null;
/** @type {Map<string, { node: HTMLElement, window: ReturnType<typeof sessionWindow> }>} */
const groups = new Map();
const personalEl = el("div", null);
listEl.append(personalEl);
// The header keeps its scroll and focus while its contents are redrawn.
const headerEl = el("div", { "data-observe-header-scroll": "", tabindex: "0" });
const scroller = el("div", {
  "data-observe-transcript": "",
  tabindex: "0",
  "aria-label": "Session transcript",
});
const body = el("div", { class: "transcript-body" });
scroller.append(body);
detailEl.append(headerEl, scroller);
const transcript = windowRows(
  scroller,
  body,
  (/** @type {TranscriptRow} */ row) =>
    row.turn ? turnRow(row.turn) : el("div", row.attrs || null, [row.text]),
  100,
  true,
);
let headerSignature = "";
let listSignature = "";
let detailSignature = "";
let liveSignature = "";

/** @param {Session} session */
function identityLine(session) {
  const parts = [session.taskId];
  if (session.repo) parts.push(session.repo);
  if (session.startedAt) parts.push(formatClock(session.startedAt));
  return parts.join(" · ");
}

/** @param {Session} session */
function sessionRow(session) {
  const hot = session.status === "failed" || session.authFailure;
  let state = "";
  if (session.id === selectedId) state = " selected";
  else if (hot) state = " hot";
  const row = el(
    "button",
    {
      type: "button",
      class: `session-row${state}`,
      "data-observe-session": session.id,
    },
    [
      el("div", { class: "row-badges" }, [
        session.kind !== "crewmate" ? badge(kindTone[session.kind], kindLabel[session.kind]) : null,
        badge(statusTone[session.status], statusLabel[session.status], {
          dot: session.status === "streaming",
        }),
        session.kind === "crewmate" && session.backend
          ? badge("outline", session.backend, { mono: true })
          : null,
        // The model is its chip on the top row (the captain's 1C), never
        // a word in the identity line below.
        session.model ? modelChip(`Session model: ${session.model}`) : null,
        session.authFailure ? badge("danger", "auth", { mono: true }) : null,
      ]),
      el("div", { class: "row-title" }, [session.title]),
      kindRoleShort[session.kind]
        ? el("div", { class: "row-role" }, [kindRoleShort[session.kind]])
        : null,
      el("div", { class: "row-identity" }, [identityLine(session)]),
      // On a reviewer's row the verdict IS the answer the row exists to
      // give; "awaiting verdict" is said out loud rather than left blank,
      // because a blank reads as a row that failed to load.
      session.routing?.reviewOf
        ? el("div", { class: "row-identity" }, [
            `${session.routing.review ?? "awaiting verdict"} · reviews ${session.routing.reviewOf}`,
          ])
        : null,
      session.usage
        ? el("div", { class: "row-usage" }, [
            `Recorded usage (${recordedModelsLabel(session.usage)}) · ${usageLine(session.usage)}`,
          ])
        : null,
    ],
  );
  row.addEventListener("click", () => select(session.id));
  return row;
}

/** @param {HTMLElement} host */
function sessionWindow(host) {
  return windowRows(
    listEl,
    host,
    (/** @type {Session & { selected: boolean }} */ row) => sessionRow(row),
    130,
  );
}

function renderList() {
  const isReview = (/** @type {Session} */ session) => Boolean(session.routing?.reviewOf);
  const sections = [
    {
      id: "orchestrator",
      title: groupLabel.orchestrator,
      rows: sessions.filter((s) => s.kind === "orchestrator"),
    },
    {
      id: "crewmate",
      title: groupLabel.crewmate,
      rows: sessions.filter((s) => s.kind === "crewmate" && !isReview(s)),
    },
    {
      id: "review",
      title: REVIEW_GROUP_LABEL,
      rows: sessions.filter((s) => s.kind === "crewmate" && isReview(s)),
    },
  ];
  for (const section of sections) {
    let group = groups.get(section.id);
    if (!group) {
      const host = el("div", null);
      const node = el("div", { "data-observe-group": section.id }, [
        el("div", { class: "group-label" }, [section.title]),
        host,
      ]);
      listEl.insertBefore(node, personalEl);
      group = { node, window: sessionWindow(host) };
      groups.set(section.id, group);
    }
    group.node.hidden = section.rows.length === 0;
    group.window.set(section.rows.map((row) => ({ ...row, selected: row.id === selectedId })));
  }
  const personal = renderMounts(mounts, panels);
  personalEl.replaceChildren(...(personal ? [personal] : []));
}

/** The list group a session's row is drawn in. @param {Session} session */
function groupOf(session) {
  if (session.kind === "orchestrator") return "orchestrator";
  return session.routing?.reviewOf ? "review" : "crewmate";
}

/**
 * @param {string} key one of the list's own keys
 * @param {number} index the focused row's place in the list
 * @param {number} count
 */
function nextIndex(key, index, count) {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return Math.max(0, Math.min(count - 1, index + (key === "ArrowDown" ? 1 : -1)));
}

// Windowed buttons remain keyboard reachable, including those not mounted.
listEl.addEventListener("keydown", (event) => {
  if (
    !(event instanceof KeyboardEvent) ||
    !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
  )
    return;
  const target =
    event.target instanceof Element ? event.target.closest("[data-observe-session]") : null;
  if (!target) return;
  const ordered = [
    ...sessions.filter((s) => s.kind === "orchestrator"),
    ...sessions.filter((s) => s.kind === "crewmate" && !s.routing?.reviewOf),
    ...sessions.filter((s) => s.kind === "crewmate" && s.routing?.reviewOf),
  ];
  const index = ordered.findIndex((s) => s.id === target.getAttribute("data-observe-session"));
  const row = ordered[nextIndex(event.key, index, ordered.length)];
  if (!row) return;
  event.preventDefault();
  groups.get(groupOf(row))?.window.focus(row.id);
});

/** @param {Session} session
 *  @param {Detail["threads"] | undefined} threads
 *  @param {Detail["requests"] | undefined} requests
 */
function detailHeader(session, threads, requests) {
  return el("div", { "data-observe-detail-header": "" }, [
    el("div", { class: "header-title" }, [
      el("span", { class: "name" }, [session.title]),
      badge(kindTone[session.kind], kindLabel[session.kind]),
      badge(statusTone[session.status], statusLabel[session.status], {
        dot: session.status === "streaming",
        mono: true,
      }),
      session.kind === "crewmate"
        ? badge("outline", session.backend || "backend unknown", { mono: true })
        : null,
      session.model ? modelChip(`Session model: ${session.model}`) : null,
      session.authFailure ? badge("danger", "auth", { mono: true }) : null,
    ]),
    kindRole[session.kind]
      ? el("div", { "data-observe-role": "" }, [kindRole[session.kind]])
      : null,
    el("div", { class: "header-identity" }, [
      el("span", null, [`task ${session.taskId}`]),
      session.repo ? el("span", null, [session.repo]) : null,
      session.startedAt ? el("span", null, [`start ${formatClock(session.startedAt)}`]) : null,
      session.endedAt ? el("span", null, [`end ${formatClock(session.endedAt)}`]) : null,
    ]),
    session.routing ? routingLine(session.routing) : null,
    threads && threads.length > 0 ? threadsLine(threads) : null,
    session.usage
      ? el("div", { class: "header-usage" }, [`Recorded usage · ${usageLine(session.usage)}`])
      : null,
    session.usage ? modelUsage(session.usage) : null,
    requests ? requestsBlock(requests) : null,
    session.usage
      ? el("div", { class: "header-usage" }, [
          requests
            ? "Coverage counts saved records, not dollars or turns; by request kind it counts requests, and one record can hold several. Unrecorded usage is not included."
            : "Coverage counts saved records, not dollars or turns. Unrecorded usage is not included.",
        ])
      : null,
  ]);
}

/** @type {TranscriptRow[]} */
let recordedRows = [];
function renderDetail() {
  const current = detail && detail.id === selectedId ? detail : null;
  const selected = sessions.find((session) => session.id === selectedId) || current;
  const signature = JSON.stringify([selected, current?.threads, current?.requests]);
  if (signature !== headerSignature) {
    headerSignature = signature;
    headerEl.replaceChildren(
      selected
        ? detailHeader(selected, current?.threads, current?.requests)
        : el("div", { class: "detail-empty" }, ["Select a session."]),
    );
  }
  if (!selected) {
    transcript.set([]);
    return;
  }
  transcript.set(transcriptRows(selected, current, recordedRows, live));
}

function renderError() {
  if (loadError) {
    errorEl.textContent = loadError;
    errorEl.removeAttribute("hidden");
  } else {
    errorEl.textContent = "";
    errorEl.setAttribute("hidden", "");
  }
}

function renderAll() {
  renderError();
  renderList();
  renderDetail();
}

/** @param {string} id */
function select(id) {
  if (id === selectedId && detailSub) return;
  selectedId = id;
  detail = null;
  live = { id, text: "", tools: [] };
  recordedRows = [];
  detailSignature = liveSignature = "";
  transcript.reset();
  resubscribe();
  renderAll();
}

function resubscribe() {
  if (detailSub) void detailSub.unsubscribe().catch(() => {});
  if (liveSub) void liveSub.unsubscribe().catch(() => {});
  const id = selectedId;
  detailSub = bridge.subscribe(
    "observe.session",
    { id },
    (/** @type {Detail} */ next) => {
      if (selectedId !== id) return;
      const signature = JSON.stringify(next);
      if (signature === detailSignature) return;
      detailSignature = signature;
      detail = next;
      recordedRows = next.turns.map((turn) => ({ id: `turn:${turn.id}`, turn }));
      renderDetail();
    },
    () => {
      if (selectedId !== id) return;
      detail = null;
      recordedRows = [];
      detailSignature = "";
      renderDetail();
    },
  );
  liveSub = bridge.subscribe("observe.live", { id }, (/** @type {Live} */ next) => {
    if (selectedId !== id) return;
    const signature = JSON.stringify(next);
    if (signature === liveSignature) return;
    liveSignature = signature;
    live = next;
    renderDetail();
  });
}

const listSub = bridge.subscribe(
  "observe.sessions",
  {},
  (/** @type {Session[]} */ next) => {
    loadError = null;
    renderError();
    const signature = JSON.stringify(next);
    if (signature === listSignature) return;
    listSignature = signature;
    sessions = next;
    renderList();
    renderDetail();
  },
  (error) => {
    loadError = error.message;
    renderAll();
  },
);
bridge.subscribe("personal.mounts", {}, (/** @type {Mounts} */ next) => {
  mounts = next.extensions;
  renderList();
});
bridge.subscribe("shell.preferences", {}, (/** @type {Preferences} */ next) => {
  panels = next.panels;
  renderList();
});
listSub.ready.catch((/** @type {Error} */ error) => {
  loadError = error.message;
  renderAll();
});
resubscribe();
renderAll();
