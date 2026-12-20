import type { Placement } from "./placement";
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
  /** The pop on show, with the words of the pops that wait behind it. */
  pop: { n: string; id: string; title: string; body: string; more: string } | null;
  /** Held open from outside, as while the card overlay is up. */
  held: boolean;
};

/** What the page tells the main process: one console line each, which arrive whole and in order. */
export type PageSignal =
  | { kind: "enter" }
  | { kind: "leave" }
  | { kind: "card"; id: string }
  | { kind: "task"; id: string }
  | { kind: "pop-done" }
  | { kind: "pop"; id: string }
  | { kind: "pop-shown"; id: string }
  | { kind: "shape"; rects: { x: number; y: number; width: number; height: number }[] };

const PREFIX = "glance:";

export function readSignal(line: string): PageSignal | undefined {
  if (!line.startsWith(PREFIX)) return undefined;
  const [, kind = "", payload = ""] = /^glance:([a-z-]+)(?::(.*))?$/s.exec(line) ?? [];
  if (kind === "enter" || kind === "leave" || kind === "pop-done") return { kind };
  if (kind === "card" || kind === "task" || kind === "pop-shown" || kind === "pop")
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
export function glancePage(placement: Placement, platform: "darwin" | "win32"): string {
  const bar = {
    x: placement.bar.x - placement.window.x,
    width: placement.bar.width,
    height: placement.bar.height,
  };
  const notch = placement.layout === "notch";
  const wing = notch ? 44 : 0;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
:root { color-scheme: dark; --bar: ${bar.height}px; --win: ${placement.window.width}px; }
* { box-sizing: border-box; margin: 0; }
html, body { background: transparent; overflow: hidden; font: 12.5px/1.3 -apple-system, "Segoe UI", system-ui, sans-serif; color: #f2f2f2; user-select: none; }
#shape { position: absolute; top: 0; left: ${bar.x}px; width: ${bar.width}px; height: var(--bar);
  background: #000; border-radius: ${platform === "win32" ? "14px" : "0 0 12px 12px"};
  overflow: hidden; transition: left .18s ease, width .18s ease, height .18s ease; }
#shape.wide { left: 0; width: var(--win); }
#shape.pop { height: calc(var(--bar) + 54px); }
#shape.open { height: calc(var(--bar) + var(--list, 0px)); }
#counts { position: absolute; top: 0; height: var(--bar); left: 0; width: ${bar.width}px; transition: left .18s ease; display: flex; align-items: center; justify-content: space-between; padding: 0 ${notch ? 0 : 14}px; }
#shape.wide #counts { left: ${bar.x}px; }
.count { display: flex; align-items: center; justify-content: center; gap: 5px; ${notch ? `width: ${wing}px;` : ""} font-weight: 600; font-variant-numeric: tabular-nums; }
.count i { width: 6px; height: 6px; border-radius: 50%; background: #9aa0a6; }
#waiting i { background: #ff9f0a; }
#working i { background: #30d158; }
#drop { position: absolute; top: var(--bar); left: 0; width: var(--win); padding: 4px 10px 10px; }
#drop h3 { font-size: 11px; font-weight: 600; color: #9aa0a6; margin: 8px 0 2px; }
.row { display: flex; align-items: baseline; gap: 8px; padding: 4px 6px; border-radius: 6px; cursor: default; }
.row:hover { background: #1c1c1e; }
.row b { font-weight: 600; flex: none; }
.row span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #d0d0d0; min-width: 0; }
.row em { margin-inline-start: auto; font-style: normal; color: #9aa0a6; flex: none; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#pop { display: none; cursor: default; padding: 4px 6px; }
#pop .t { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#pop .b { color: #d0d0d0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#pop .m { color: #9aa0a6; font-size: 11px; }
#line { position: absolute; left: 10px; right: 10px; bottom: 4px; height: 2px; background: #3a3a3c; border-radius: 1px; overflow: hidden; display: none; }
#line u { display: block; height: 100%; background: #ff9f0a; transform-origin: left; animation: down ${POP_MS}ms linear forwards; }
#shape.rtl #line u { transform-origin: right; }
#shape.hold #line u { animation-play-state: paused; }
@keyframes down { from { transform: scaleX(1); } to { transform: scaleX(0); } }
@media (prefers-reduced-motion: reduce) { #shape, #counts { transition: none; } #line u { animation: none; } }
[dir=rtl] .row em { margin-inline-start: auto; }
</style></head><body>
<div id="shape"><div id="counts"><div class="count" id="left"><i></i><span></span></div><div class="count" id="right"><i></i><span></span></div></div>
<div id="drop"><div id="pop"><div class="t"></div><div class="b" data-body></div><div class="m"></div></div><div id="list"></div></div><div id="line"><u></u></div></div>
<script>
(function () {
  var shape = document.getElementById("shape"), view = null, shownPop = "", rest = 0, popTimer = 0, inside = false, opened = false;
  function signal(kind, payload) { console.info("glance:" + kind + (payload === undefined ? "" : ":" + payload)); }
  function text(el, s) { el.textContent = s; }
  function row(into, key, title, extra, action, id) {
    var r = document.createElement("div"); r.className = "row"; r.setAttribute("data-row", "");
    var b = document.createElement("b"); text(b, key); r.appendChild(b);
    var s = document.createElement("span"); text(s, title); r.appendChild(s);
    if (extra) { var e = document.createElement("em"); text(e, extra); r.appendChild(e); }
    r.addEventListener("click", function () { signal(action, id); });
    into.appendChild(r);
  }
  function report() {
    // The shape asked for, never the one measured mid-move: a shape that is still shrinking must not leave the window catching clicks outside the drawn one.
    var barH = parseFloat(getComputedStyle(shape).getPropertyValue("--bar"));
    var wide = shape.classList.contains("wide");
    var h = shape.classList.contains("open") ? barH + (view ? listHeight() : 0) : shape.classList.contains("pop") ? barH + 54 : barH;
    var w = wide ? document.documentElement.clientWidth : ${bar.width};
    var x = wide ? 0 : ${bar.x};
    signal("shape", JSON.stringify([{ x: Math.round(x), y: 0, width: Math.round(w), height: Math.round(h) }]));
  }
  function listHeight() {
    var n = view.cards.length + view.tasks.length, heads = (view.cards.length ? 1 : 0) + (view.tasks.length ? 1 : 0);
    return Math.min(300 - 4, 14 + n * 26 + heads * 24);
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
    p.style.display = pop ? "block" : "none";
    line.style.display = pop ? "block" : "none";
    report();
    // Told only once the pop's words are on screen: a pop the list is covering is not yet drawn, and the countdown starts when it is.
    var drawn = pop && view && view.pop ? view.pop.n : "";
    if (drawn !== shownPop) { shownPop = drawn; if (drawn) { signal("pop-shown", drawn); arm(); } }
  }
  function arm() {
    clearTimeout(popTimer);
    if (!view || !view.pop || opened || view.held) return;
    var u = document.querySelector("#line u"); u.style.animation = "none"; void u.offsetWidth; u.style.animation = "";
    popTimer = setTimeout(function () { if (!inside) signal("pop-done"); }, ${POP_MS});
  }
  window.glance = function (next) {
    view = next;
    document.documentElement.dir = next.rtl ? "rtl" : "ltr";
    var a = next.rtl ? next.waiting : next.working, b = next.rtl ? next.working : next.waiting;
    var left = document.getElementById("left"), right = document.getElementById("right");
    left.id = "left"; text(left.querySelector("span"), a); text(right.querySelector("span"), b);
    var leftIsWorking = !next.rtl;
    left.setAttribute("aria-label", (leftIsWorking ? next.workingLabel : next.waitingLabel) + ": " + a);
    right.setAttribute("aria-label", (leftIsWorking ? next.waitingLabel : next.workingLabel) + ": " + b);
    left.querySelector("i").style.background = leftIsWorking ? "#30d158" : "#ff9f0a";
    right.querySelector("i").style.background = leftIsWorking ? "#ff9f0a" : "#30d158";
    var list = document.getElementById("list"); list.textContent = "";
    if (next.cards.length) { var h = document.createElement("h3"); text(h, next.waitingHeading); list.appendChild(h); next.cards.forEach(function (c) { row(list, c.ask, c.title, c.project, "card", c.id); }); }
    if (next.tasks.length) { var h2 = document.createElement("h3"); text(h2, next.workingHeading); list.appendChild(h2); next.tasks.forEach(function (t) { row(list, t.key, t.title, "", "task", t.id); }); }
    var p = document.getElementById("pop");
    if (next.pop) {
      text(p.querySelector(".t"), next.pop.title); text(p.querySelector(".b"), next.pop.body); text(p.querySelector(".m"), next.pop.more);
      p.onclick = function () { signal("pop", next.pop.n); };
    }
    layout();
  };
  shape.addEventListener("mouseenter", function () {
    inside = true; signal("enter"); layout();
    clearTimeout(rest);
    rest = setTimeout(function () { if (inside) { opened = true; layout(); } }, ${HOVER_MS});
  });
  shape.addEventListener("mouseleave", function () {
    inside = false; clearTimeout(rest); var wasOpen = opened; opened = false; layout(); signal("leave");
    if (view && view.pop && !wasOpen) { clearTimeout(popTimer); popTimer = setTimeout(function () { signal("pop-done"); }, 1500); }
  });
})();
</script></body></html>`;
}
