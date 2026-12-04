/**
 * Puts words on the clipboard from a page that may not be a secure context
 * (docs/web-view.md, "A page that is not a secure context"): over plain
 * `http` at a private address a browser leaves `navigator.clipboard`
 * undefined. The old `execCommand("copy")` still works from a press there.
 * Rejects when neither way worked, as `writeText` does.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  const held = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.body.appendChild(field);
  try {
    field.select();
    if (!document.execCommand("copy")) throw new Error("copy refused");
  } finally {
    field.remove();
    held?.focus();
  }
}
