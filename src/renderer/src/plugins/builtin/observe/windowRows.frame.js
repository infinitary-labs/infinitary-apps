// @ts-check
/** The windowed scroller Observe's transcript and session groups are drawn in. */
import { el } from "./dom.frame.js";

/** Distance from the bottom that still counts as pinned. */
const STICK_THRESHOLD_PX = 24;

/** @param {Element} scroller */
function atBottom(scroller) {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= STICK_THRESHOLD_PX;
}

/**
 * Variable-height window, local to this frame. Only the viewport plus one
 * viewport of overscan is DOM. Offscreen heights are estimates until visited;
 * measured rows are keyed by id. A correction preserves the visible row and
 * its pixel offset, not an ever-drifting numeric scrollTop. Browser anchoring
 * is disabled in CSS so it cannot apply the correction a second time.
 *
 * @template {{ id: string }} T
 * @param {Element} viewport
 * @param {HTMLElement} host
 * @param {(row: T) => HTMLElement} render
 * @param {number} estimate
 * @param {boolean} [follow]
 */
export function windowRows(viewport, host, render, estimate, follow = false) {
  /** @typedef {{ value: T, signature: string, height: number, node?: HTMLElement }} Item */
  /** @type {Item[]} */
  let items = [];
  /** @type {Map<string, Item>} */
  let byId = new Map();
  let offsets = [0];
  let pinned = follow;
  let writtenTop = -1;
  let frame = 0;
  /** @type {Set<Item>} */
  const mounted = new Set();
  /** @type {{ id: string, offset: number } | null} */
  let pendingAnchor = null;
  let pendingTop = 0;
  /** @type {string | null} */
  let focusId = null;
  const top = el("div", { "aria-hidden": "true" });
  const bottom = el("div", { "aria-hidden": "true" });
  host.append(top, bottom);

  function origin() {
    return (
      host.getBoundingClientRect().top -
      viewport.getBoundingClientRect().top +
      viewport.scrollTop +
      (Number.parseFloat(getComputedStyle(host).paddingTop) || 0)
    );
  }
  /** Index of the row containing a local y. @param {number} y */
  function indexAt(y) {
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((offsets[mid + 1] || 0) <= y) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(lo, Math.max(0, items.length - 1));
  }
  function anchor() {
    const y = viewport.scrollTop - origin();
    if (pinned || y < 0 || y >= (offsets[items.length] || 0)) return null;
    const index = indexAt(y);
    const item = items[index];
    return item ? { id: item.value.id, offset: y - (offsets[index] || 0) } : null;
  }
  function readingAnchor() {
    return pendingAnchor && Math.abs(viewport.scrollTop - pendingTop) < 1
      ? pendingAnchor
      : anchor();
  }
  function layout() {
    offsets = [0];
    let total = 0;
    for (const item of items) {
      total += item.height;
      offsets.push(total);
    }
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function paint() {
    frame = 0;
    if (!host.isConnected || viewport.clientHeight === 0) return;
    // Old measurements remain estimates after resize; mounted rows and
    // every subsequent visit measure at the current width and font size.
    // Explicit scrolling wins over an update queued earlier in this frame.
    const saved = readingAnchor();
    pendingAnchor = null;
    const startY = origin();
    if (!pinned && saved) restore(saved, startY);
    const y = pinned
      ? Math.max(0, (offsets[items.length] || 0) - viewport.clientHeight)
      : viewport.scrollTop - startY;
    const overscan = viewport.clientHeight;
    const first =
      items.length && y < (offsets[items.length] || 0) + overscan
        ? indexAt(Math.max(0, y - overscan))
        : items.length;
    const end =
      y + viewport.clientHeight + overscan < 0
        ? 0
        : Math.min(items.length, indexAt(y + viewport.clientHeight + overscan) + 1);
    const visible = items.slice(Math.min(first, end), end);
    const keep = new Set(visible);
    for (const item of mounted) {
      if (!keep.has(item)) {
        item.node?.remove();
        delete item.node;
        mounted.delete(item);
      }
    }
    let previous = top;
    for (const item of visible) {
      if (!item.node)
        item.node = el("div", { class: "window-row", "data-window-id": item.value.id }, [
          render(item.value),
        ]);
      mounted.add(item);
      if (previous.nextSibling !== item.node) host.insertBefore(item.node, previous.nextSibling);
      previous = item.node;
    }
    top.style.height = `${offsets[Math.min(first, end)] || 0}px`;
    bottom.style.height = `${(offsets[items.length] || 0) - (offsets[end] || 0)}px`;
    let changed = false;
    for (const item of visible) {
      const height = item.node?.getBoundingClientRect().height || estimate;
      if (Math.abs(height - item.height) > 0.25) {
        item.height = height;
        changed = true;
      }
    }
    if (changed) {
      layout();
      top.style.height = `${offsets[Math.min(first, end)] || 0}px`;
      bottom.style.height = `${(offsets[items.length] || 0) - (offsets[end] || 0)}px`;
    }
    if (pinned) setTop(viewport.scrollHeight);
    else if (saved) restore(saved, origin());
    if (focusId) {
      const button = byId.get(focusId)?.node?.querySelector("button");
      if (button) {
        button.focus({ preventScroll: true });
        focusId = null;
      }
    }
    // A measured tall row may have pushed the range away from the viewport.
    // Fill on the next frame, never synchronously render the entire history.
    if (changed) schedule();
  }
  /** @param {number} value */
  function setTop(value) {
    viewport.scrollTop = value;
    writtenTop = viewport.scrollTop;
  }
  /** @param {{ id: string, offset: number }} saved @param {number} start */
  function restore(saved, start) {
    const index = items.findIndex((item) => item.value.id === saved.id);
    if (index >= 0)
      setTop(
        start +
          (offsets[index] || 0) +
          Math.min(saved.offset, (items[index]?.height || estimate) - 1),
      );
  }
  viewport.addEventListener(
    "scroll",
    () => {
      if (Math.abs(viewport.scrollTop - writtenTop) > 1) pinned = follow && atBottom(viewport);
      schedule();
    },
    { passive: true },
  );
  const observer = new ResizeObserver(schedule);
  observer.observe(viewport);
  void document.fonts.ready.then(schedule);
  return {
    /** @param {T[]} rows */
    set(rows) {
      const saved = readingAnchor();
      let changed = rows.length !== items.length;
      const next = rows.map((value, index) => {
        const old = byId.get(value.id);
        if (old?.value === value) {
          if (items[index] !== old) changed = true;
          return old;
        }
        const signature = JSON.stringify(value);
        if (old?.signature === signature) {
          if (items[index] !== old) changed = true;
          return old;
        }
        changed = true;
        if (old?.node?.contains(document.activeElement)) focusId = value.id;
        return { value, signature, height: old?.height || estimate };
      });
      // Capture before ANY group changes DOM: a preceding group's new
      // height must not move the crew row the reader is looking at.
      pendingAnchor = saved;
      pendingTop = viewport.scrollTop;
      schedule();
      if (!changed) return;
      items = next;
      byId = new Map(items.map((item) => [item.value.id, item]));
      layout();
    },
    reset() {
      pinned = follow;
      pendingAnchor = null;
      focusId = null;
      // A set may be queued but not painted: mounted still owns the old
      // nodes, while items already names the new data.
      for (const item of mounted) item.node?.remove();
      items = [];
      byId.clear();
      mounted.clear();
      layout();
      top.style.height = bottom.style.height = "0px";
      setTop(0);
    },
    /** @param {string} id */
    focus(id) {
      const index = items.findIndex((item) => item.value.id === id);
      if (index < 0) return;
      pinned = false;
      pendingAnchor = null;
      focusId = id;
      setTop(origin() + (offsets[index] || 0));
      schedule();
    },
  };
}
