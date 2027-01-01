import { type RefObject, useEffect, useRef } from "react";

const CONTROLS =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]';

/**
 * The keys of a dialog over the window (`ConsentDialog`, the custom API
 * dialog): focus starts on its first control; Tab and
 * ⇧Tab stay inside it, also from the dialog itself, which holds focus after a
 * press on its own words; Escape closes it alone, never Settings around it; and
 * closing gives focus back to what had it before it opened.
 */
export function useModalKeys(root: RefObject<HTMLElement | null>, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const controls = () => [...(root.current?.querySelectorAll<HTMLElement>(CONTROLS) ?? [])];
    controls()[0]?.focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = controls();
      const head = items[0];
      const tail = items.at(-1);
      const at = document.activeElement;
      if (event.shiftKey && (at === head || at === root.current)) {
        event.preventDefault();
        tail?.focus();
      } else if (!event.shiftKey && at === tail) {
        event.preventDefault();
        head?.focus();
      }
    };
    document.addEventListener("keydown", keys);
    return () => {
      document.removeEventListener("keydown", keys);
      previous?.focus();
    };
  }, [root]);
}
