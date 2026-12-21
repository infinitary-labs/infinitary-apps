/**
 * Choosing from a list, as the page runs it (docs/task-browser.md, "A list's
 * option"). Runs on the element a ref names, inside its own document.
 *
 * It answers a string, the outcome as JSON, or, for a list the page draws
 * itself, the matched option's element, scrolled to where a press at its
 * middle lands: the host then presses it with real input, since such a list
 * may listen for nothing but the pointer. `orType` says a field that takes
 * typed words is left to the typing.
 */
export const CHOOSE_OPTION = `function (wanted, orType) {
  const say = (outcome) => JSON.stringify(outcome);
  const norm = (text) => String(text).replace(/\\s+/g, " ").trim().toLowerCase();
  if (this instanceof HTMLSelectElement) {
    const options = Array.from(this.options);
    const match =
      options.find((option) => norm(option.label) === norm(wanted)) ||
      options.find((option) => option.value === wanted);
    if (!match) return say({ kind: "no-match", options: options.map((option) => option.label.trim()) });
    match.selected = true;
    this.dispatchEvent(new Event("input", { bubbles: true }));
    this.dispatchEvent(new Event("change", { bubbles: true }));
    return say({ kind: "chosen" });
  }
  const role = this.getAttribute("role");
  if (role !== "listbox" && role !== "combobox") return say({ kind: "not-a-list" });
  const typed = this.matches("textarea, input:not([type=button]):not([type=submit])")
    ? !this.readOnly
    : this.isContentEditable;
  if (orType && (typed || this.querySelector("input:not([readonly]), textarea:not([readonly])"))) {
    return say({ kind: "not-a-list" });
  }
  // The options are the element's own, and those of whatever it says it
  // controls or owns, such as a list drawn at the end of the page.
  const root = this.getRootNode();
  const holders = [this];
  const named = (element) => {
    for (const attribute of ["aria-controls", "aria-owns"]) {
      for (const id of (element.getAttribute(attribute) || "").split(/\\s+/)) {
        const found = id && root.getElementById(id);
        if (found && !holders.includes(found)) holders.push(found);
      }
    }
  };
  const options = new Set();
  for (let at = 0; at < holders.length; at += 1) {
    const holder = holders[at];
    for (const element of [holder, ...holder.querySelectorAll("[aria-controls], [aria-owns]")]) {
      named(element);
    }
    if (holder.matches('[role="option"]')) options.add(holder);
    for (const option of holder.querySelectorAll('[role="option"]')) options.add(option);
  }
  const shown = [...options].filter(
    (option) =>
      option.getClientRects().length > 0 &&
      option.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
  );
  if (shown.length === 0) {
    const opens =
      role === "combobox" &&
      this.getAttribute("aria-expanded") !== "true" &&
      ["aria-expanded", "aria-haspopup", "aria-controls", "aria-owns"].some((name) => this.hasAttribute(name));
    return say({ kind: opens ? "closed" : "not-a-list" });
  }
  // An option answers to its accessible name, which the outline shows, and to
  // the words drawn on it: "Hours 17" and "17" where a list names them apart.
  const flat = (text) => String(text || "").replace(/\\s+/g, " ").trim();
  const names = (option) => {
    const labelled = (option.getAttribute("aria-labelledby") || "")
      .split(/\\s+/)
      .map((id) => (id && option.getRootNode().getElementById(id)?.textContent) || "")
      .join(" ");
    return [labelled, option.getAttribute("aria-label"), option.innerText || option.textContent]
      .map(flat)
      .filter(Boolean);
  };
  const label = (option) => names(option)[0] || "";
  let matches = shown.filter((option) => names(option).some((name) => norm(name) === norm(wanted)));
  if (matches.length === 0) matches = shown.filter((option) => option.getAttribute("data-value") === wanted);
  if (matches.length === 0) return say({ kind: "no-match", options: shown.map(label) });
  if (matches.length > 1) return say({ kind: "ambiguous" });
  const match = matches[0];
  if (match.closest('[aria-disabled="true"]') || match.matches(":disabled")) return say({ kind: "disabled" });
  // What a press at the option's middle would land on: a list's own scroll or
  // a bar stuck over it can hide an option that has a place on the page.
  const reached = () => {
    const box = match.getBoundingClientRect();
    let hit = match.getRootNode().elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    while (hit && hit !== match) hit = hit.parentNode || hit.host;
    return hit === match;
  };
  match.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  if (!reached()) match.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  return reached() ? match : say({ kind: "covered" });
}`;
