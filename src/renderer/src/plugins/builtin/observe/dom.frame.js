// @ts-check
/**
 * The few element builders Observe's frame draws with. No innerHTML: every
 * string a session carries lands through a text node.
 */

/**
 * @template {Element} T
 * @param {T | null} node
 * @returns {T}
 */
export function must(node) {
  if (!node) throw new Error("Observe template markup is missing a region");
  return node;
}

/**
 * @param {string} tag
 * @param {Record<string, string> | null} attrs
 * @param {(Node | string | null | false | undefined)[]} [children]
 * @returns {HTMLElement}
 */
export function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  for (const child of children || []) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

/**
 * @param {string} tone
 * @param {string} text
 * @param {{ mono?: boolean, dot?: boolean }} [options]
 */
export function badge(tone, text, options) {
  const opts = options || {};
  return el("span", { class: `badge ${tone}${opts.mono ? " mono" : ""}` }, [
    opts.dot ? el("span", { class: "dot" }) : null,
    text,
  ]);
}

/**
 * A model named in a container's top row: the outline chip in mono, never
 * truncated (the design skill's ModelChip).
 * @param {string} label
 */
export function modelChip(label) {
  const chip = badge("outline", label, { mono: true });
  chip.setAttribute("data-model-chip", "");
  return chip;
}
