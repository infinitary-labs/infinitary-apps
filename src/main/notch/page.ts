import { LEFT_WING_WIDTH, type Placement, RIGHT_WING_WIDTH } from "./placement";
import { HOVER_MS, POP_MS } from "./state";

/** What the page draws, as the main process hands it over (`window.glance(state)`). */
export type GlanceView = {
  working: string;
  waiting: string;
  workingLabel: string;
  waitingLabel: string;
  waitingHeading: string;
  workingHeading: string;
  rtl: boolean;
  cards: { id: string; title: string; ask: string; project: string }[];
  tasks: { id: string; key: string; title: string }[];
  /** The pop on show: its one line is the first mate's name (when a person keeps several), the ask, the card's name and how many more wait. */
  pop: { n: string; id: string; from: string; title: string; body: string; more: string } | null;
  /** Held open from outside, as while the card overlay is up. */
  held: boolean;
};

/** What the page tells the main process: one console line each, which arrive whole and in order. */
export type PageSignal =
  | { kind: "enter" }
  | { kind: "leave" }
  | { kind: "card"; id: string }
  | { kind: "task"; id: string }
  | { kind: "pop-done"; id: string }
  | { kind: "pop"; id: string }
  | { kind: "pop-shown"; id: string }
  | { kind: "shape"; rects: { x: number; y: number; width: number; height: number }[] };

const PREFIX = "glance:";

export function readSignal(line: string): PageSignal | undefined {
  if (!line.startsWith(PREFIX)) return undefined;
  const [, kind = "", payload = ""] = /^glance:([a-z-]+)(?::(.*))?$/s.exec(line) ?? [];
  if (kind === "enter" || kind === "leave") return { kind };
  if (
    kind === "card" ||
    kind === "task" ||
    kind === "pop-shown" ||
    kind === "pop" ||
    kind === "pop-done"
  )
    return payload ? { kind, id: payload } : undefined;
  if (kind === "shape") {
    try {
      return { kind, rects: JSON.parse(payload) };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * One black shape that grows and shrinks: at rest it is the counts' row, open
 * it drops the list, and a pop drops one line under the counts. The counts sit
 * in the row and never move or hide while the shape is out. No timer runs
 * while idle: the pop's countdown is a CSS animation, and the only timeouts
 * are the hover rest and the pop's end, each set by a pointer or a pop.
 */
export function glancePage(
  placement: Placement,
  platform: "darwin" | "win32",
  popMs: number = POP_MS,
): string {
  const bar = {
    x: placement.bar.x - placement.window.x,
    width: placement.bar.width,
    height: placement.bar.height,
  };
  const notch = placement.layout === "notch";
  const leftWing = notch ? LEFT_WING_WIDTH : 0;
  const rightWing = notch ? RIGHT_WING_WIDTH : 0;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
:root { color-scheme: dark; --hot: #ffa257; --accent: #7fdcff; --bar: ${bar.height}px; --win: ${placement.window.width}px; --bx: ${bar.x}px; --bw: ${bar.width}px; }
* { box-sizing: border-box; margin: 0; }
html, body { background: transparent; overflow: hidden; font: 12.5px/1.3 -apple-system, "Segoe UI", system-ui, sans-serif; color: #f2f2f2; user-select: none; }
#shape { position: absolute; top: 0; left: var(--bx); width: var(--bw); height: var(--bar);
  background: #000; border-radius: ${platform === "win32" ? "14px" : "0 0 12px 12px"};
  overflow: hidden; transition: left .18s ease, width .18s ease, height .18s ease; }
#shape.wide { left: 0; width: var(--win); }
#shape.pop { height: calc(var(--bar) + 30px); }
#shape.open { height: calc(var(--bar) + var(--list, 0px)); }
#counts { position: absolute; top: 0; height: var(--bar); left: 0; width: var(--bw); direction: ltr; transition: left .18s ease; display: flex; align-items: center; justify-content: space-between; padding: 0 ${notch ? 0 : 14}px; }
#shape.wide #counts { left: var(--bx); }
.count { display: flex; align-items: center; justify-content: center; gap: 5px; font-weight: 600; font-variant-numeric: tabular-nums; }
${notch ? `#left { width: ${leftWing}px; } #right { width: ${rightWing}px; }` : ""}
.count i { width: 6px; height: 6px; border-radius: 50%; background: #9aa0a6; }
#waiting i { background: var(--accent); }
#working i { background: var(--hot); }
#drop { position: absolute; top: var(--bar); left: 0; width: var(--win); padding: 4px 10px 10px; }
#drop h3 { font-size: 11px; font-weight: 600; color: #9aa0a6; margin: 8px 0 2px; }
.row { outline: none; display: flex; align-items: baseline; gap: 8px; padding: 4px 6px; border-radius: 6px; cursor: default; }
.row:hover, .row:focus-visible { background: #1c1c1e; }
.row:focus-visible { box-shadow: inset 0 0 0 1.5px var(--accent); }
.row b { font-weight: 600; flex: none; }
.row span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #d0d0d0; min-width: 0; }
.row em { margin-inline-start: auto; font-style: normal; color: #9aa0a6; flex: none; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#pop { display: none; align-items: baseline; gap: 6px; cursor: default; padding: 2px 10px; white-space: nowrap; }
#pop .f, #pop .t { font-weight: 600; flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
#pop .f:not(:empty)::after { content: " \\00b7"; }
#pop .b { color: #d0d0d0; flex: 1 100 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
#pop .m { color: #9aa0a6; font-size: 11px; flex: none; }
#line { position: absolute; left: 10px; right: 10px; bottom: 4px; height: 2px; background: #3a3a3c; border-radius: 1px; overflow: hidden; display: none; }
#line u { display: block; height: 100%; background: var(--accent); transform-origin: left; animation: down ${popMs}ms linear forwards; }
#shape.rtl #line u { transform-origin: right; }
#shape.hold #line u { animation-play-state: paused; }
@keyframes down { from { transform: scaleX(1); } to { transform: scaleX(0); } }
@media (prefers-reduced-motion: reduce) { #shape, #counts { transition: none; } #line u { animation: none; } }
[dir=rtl] .row em { margin-inline-start: auto; }
</style></head><body>
<div id="shape"><div id="counts"><div class="count" id="left"><i></i><span></span></div><div class="count" id="right"><i></i><span></span></div></div>
<div id="drop"><div id="pop"><div class="f"></div><div class="t"></div><div class="b" data-body></div><div class="m"></div></div><div id="list"></div></div><div id="line"><u></u></div></div>
<script>
(function () {
  var shape = document.getElementById("shape"), view = null, shownPop = "", rest = 0, popTimer = 0, inside = false, opened = false, armed = "";
  var remaining = ${popMs}, startedAt = 0, running = false;
  var RT = ${platform === "win32" ? 14 : 0}, RB = ${platform === "win32" ? 14 : 12};
  function signal(kind, payload) { console.info("glance:" + kind + (payload === undefined ? "" : ":" + payload)); }
  function text(el, s) { el.textContent = s; }
  function css(name) { return parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)); }
  function row(into, key, title, extra, action, id) {
    var r = document.createElement("div"); r.className = "row"; r.setAttribute("data-row", ""); r.setAttribute("data-" + action, id);
    r.setAttribute("role", "button"); r.tabIndex = 0;
    var b = document.createElement("b"); text(b, key); r.appendChild(b);
    var s = document.createElement("span"); text(s, title); r.appendChild(s);
    if (extra) { var e = document.createElement("em"); text(e, extra); r.appendChild(e); }
    r.addEventListener("click", function () { signal(action, id); });
    // The list is one set of buttons the keys reach: Enter or Space acts, the arrows walk the rows.
    r.addEventListener("keydown", function (event) {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); signal(action, id); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      var rows = Array.prototype.slice.call(document.querySelectorAll("#list .row")), at = rows.indexOf(r);
      var next = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) { event.preventDefault(); next.focus(); }
    });
    into.appendChild(r);
  }
  function listHeight() {
    var n = view.cards.length + view.tasks.length, heads = (view.cards.length ? 1 : 0) + (view.tasks.length ? 1 : 0);
    return Math.min(300 - 4, 14 + n * 26 + heads * 24);
  }
  // Rows of the drawn shape, a pixel each where a corner rounds: the window takes clicks nowhere else.
  function inset(r, k) { var dy = r - (k + 0.5); return Math.ceil(r - Math.sqrt(Math.max(0, r * r - dy * dy))); }
  function rounded(x, w, h) {
    var out = [], rt = Math.min(RT, Math.floor(h / 2), Math.floor(w / 2)), rb = Math.min(RB, Math.floor(h / 2), Math.floor(w / 2));
    function add(rx, ry, rw, rh) { if (rw > 0 && rh > 0) out.push({ x: Math.round(rx), y: ry, width: Math.round(rw), height: rh }); }
    for (var k = 0; k < rt; k++) { var i = inset(rt, k); add(x + i, k, w - 2 * i, 1); }
    add(x, rt, w, h - rt - rb);
    for (var t = 0; t < rb; t++) { var i2 = inset(rb, rb - 1 - t); add(x + i2, h - rb + t, w - 2 * i2, 1); }
    return out;
  }
  function target() {
    var barH = css("--bar"), wide = shape.classList.contains("wide");
    var h = shape.classList.contains("open") ? barH + (view ? listHeight() : 0) : shape.classList.contains("pop") ? barH + 30 : barH;
    return { x: wide ? 0 : css("--bx"), width: wide ? document.documentElement.clientWidth : css("--bw"), height: h };
  }
  function report() {
    // Only what is drawn takes clicks: the smaller of the shape asked for and the one on screen, so a growing shape takes none of its room before it is drawn, and a shrinking one lets go at once.
    var t = target(), d = shape.getBoundingClientRect();
    var left = Math.max(t.x, d.left), right = Math.min(t.x + t.width, d.right), bottom = Math.min(t.height, d.bottom);
    signal("shape", JSON.stringify(rounded(left, right - left, Math.round(bottom))));
  }
  shape.addEventListener("transitionend", report);
  function stop() { if (running) remaining -= Date.now() - startedAt; running = false; clearTimeout(popTimer); }
  // The pop's remaining time runs only while it is drawn and nothing holds it; a hover pauses it and the rest of the six seconds resumes.
  function run() {
    clearTimeout(popTimer); running = false;
    if (!view || !view.pop || opened || view.held || inside) return;
    var n = view.pop.n; startedAt = Date.now(); running = true;
    popTimer = setTimeout(function () { running = false; signal("pop-done", n); }, Math.max(0, remaining));
  }
  // The line shows the same time the pop has left: an animation hidden and drawn again would start over.
  function syncLine() {
    var u = document.querySelector("#line u"); u.style.animation = "none"; void u.offsetWidth; u.style.animation = "";
    u.style.animationDelay = (remaining - ${popMs}) + "ms";
  }
  function arm() {
    remaining = ${popMs};
    syncLine();
    run();
  }
  function layout() {
    var open = opened || (view && view.held), pop = !open && view && view.pop;
    var wide = open || pop;
    shape.classList.toggle("wide", !!wide);
    shape.classList.toggle("open", !!open);
    shape.classList.toggle("pop", !!pop);
    shape.classList.toggle("rtl", !!(view && view.rtl));
    shape.classList.toggle("hold", inside);
    if (open && view) shape.style.setProperty("--list", listHeight() + "px");
    document.getElementById("list").style.display = open ? "block" : "none";
    var p = document.getElementById("pop"), line = document.getElementById("line");
    p.style.display = pop ? "flex" : "none";
    line.style.display = pop ? "block" : "none";
    report();
    // Told only once the pop's words are on screen: a pop the list is covering is not yet drawn, and the countdown starts when it is.
    var drawn = pop && view && view.pop ? view.pop.n : "";
    // A pop's six seconds start once, when it is first drawn: covered by the list and drawn again, it goes on with what it had left.
    if (drawn !== shownPop) { shownPop = drawn; if (drawn) { signal("pop-shown", drawn); if (drawn !== armed) { armed = drawn; arm(); } else { syncLine(); run(); } } else stop(); }
    else if (open) stop();
  }
  window.glance = function (next) {
    view = next;
    document.documentElement.dir = next.rtl ? "rtl" : "ltr";
    // The counts' row keeps its own left to right order, so the values swap once: the working count on the right in a right to left language.
    var a = next.rtl ? next.waiting : next.working, b = next.rtl ? next.working : next.waiting;
    var left = document.getElementById("left"), right = document.getElementById("right");
    text(left.querySelector("span"), a); text(right.querySelector("span"), b);
    var leftIsWorking = !next.rtl;
    left.setAttribute("aria-label", (leftIsWorking ? next.workingLabel : next.waitingLabel) + ": " + a);
    right.setAttribute("aria-label", (leftIsWorking ? next.waitingLabel : next.workingLabel) + ": " + b);
    left.querySelector("i").style.background = leftIsWorking ? "var(--hot)" : "var(--accent)";
    right.querySelector("i").style.background = leftIsWorking ? "var(--accent)" : "var(--hot)";
    var list = document.getElementById("list"); list.textContent = "";
    if (next.cards.length) { var h = document.createElement("h3"); text(h, next.waitingHeading); list.appendChild(h); next.cards.forEach(function (c) { row(list, c.ask, c.title, c.project, "card", c.id); }); }
    if (next.tasks.length) { var h2 = document.createElement("h3"); text(h2, next.workingHeading); list.appendChild(h2); next.tasks.forEach(function (t) { row(list, t.key, t.title, "", "task", t.id); }); }
    var p = document.getElementById("pop");
    if (next.pop) {
      text(p.querySelector(".f"), next.pop.from); text(p.querySelector(".t"), next.pop.title); text(p.querySelector(".b"), next.pop.body); text(p.querySelector(".m"), next.pop.more);
      p.onclick = function () { signal("pop", next.pop.n); };
    }
    layout();
  };
  // The display changed size or moved: the bar's own place and size follow the window's, together.
  window.place = function (g) {
    var root = document.documentElement.style;
    root.setProperty("--bx", g.x + "px"); root.setProperty("--bw", g.width + "px");
    root.setProperty("--bar", g.height + "px"); root.setProperty("--win", g.window + "px");
    layout();
  };
  shape.addEventListener("mouseenter", function () {
    stop(); inside = true; signal("enter"); layout();
    clearTimeout(rest);
    // A pop on show is held by the pointer, not replaced by the list: the list comes once the pop is gone.
    rest = setTimeout(function () { if (inside && !(view && view.pop)) { opened = true; layout(); } }, ${HOVER_MS});
  });
  shape.addEventListener("mouseleave", function () {
    inside = false; clearTimeout(rest); opened = false; layout(); signal("leave");
    run();
  });
})();
</script></body></html>`;
}
