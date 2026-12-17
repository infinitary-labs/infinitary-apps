import {
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
  useEffect,
  useRef,
  useState,
} from "react";
import "./soundControl.css";

/**
 * What the sound button's pill and the Read aloud button's pill share
 * (docs/ambient-music.md, docs/read-aloud.md): opening on a rest of the
 * pointer or on keyboard focus, closing on Escape, the name button that
 * opens a list, and the list's arrow keys. Each button draws its own
 * contents and says what the Left and Right arrows change.
 */
export function usePill(asked: boolean, clearAsk: () => void) {
  const [rested, setRested] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [listed, setListed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const name = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // The list takes focus once drawn when keys or a command opened it.
  const focusList = useRef(false);
  const rest = useRef<number | undefined>(undefined);
  const nameRest = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      window.clearTimeout(rest.current);
      window.clearTimeout(nameRest.current);
    },
    [],
  );
  const open = !dismissed && (rested || focused);
  const listOpen = open && listed;
  // Closing the pill closes the list with it.
  useEffect(() => {
    if (!open) setListed(false);
  }, [open]);
  const showList = (withFocus: boolean) => {
    focusList.current = withFocus;
    setDismissed(false);
    setListed(true);
  };
  useEffect(() => {
    if (!asked) return;
    clearAsk();
    focusList.current = true;
    setDismissed(false);
    setFocused(true);
    setListed(true);
  }, [asked, clearAsk]);
  useEffect(() => {
    if (!listOpen || !focusList.current) return;
    focusList.current = false;
    list.current?.querySelector<HTMLElement>("[tabindex='0']")?.focus({ preventScroll: true });
  }, [listOpen]);

  /** The button's group: rest, focus and keys. `step` moves the value by a direction, up when true. */
  const group = (step: (up: boolean) => void) => ({
    onPointerEnter: (event: React.PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      setDismissed(false);
      rest.current = window.setTimeout(() => setRested(true), 500);
    },
    onPointerLeave: () => {
      window.clearTimeout(rest.current);
      window.clearTimeout(nameRest.current);
      setRested(false);
    },
    onFocus: (event: React.FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setDismissed(false);
      if (event.target.matches(":focus-visible")) setFocused(true);
    },
    onBlur: (event: React.FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === "Escape" && listOpen) {
        // The list first, then the pill, each giving focus back to where it opened.
        event.preventDefault();
        event.stopPropagation();
        if (list.current?.contains(document.activeElement)) name.current?.focus();
        setListed(false);
        return;
      }
      if (event.key === "Escape" && open) {
        event.preventDefault();
        event.stopPropagation();
        button.current?.focus();
        setDismissed(true);
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      // The value moves only from the button and the slider.
      if (event.target !== button.current && !(event.target as Element).matches("input")) return;
      event.preventDefault();
      event.stopPropagation();
      setDismissed(false);
      setFocused(true);
      const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
      step((event.key === "ArrowRight") !== rtl);
    },
  });

  /** The name button that opens the list. */
  const nameButton = {
    ref: name,
    onClick: (event: React.MouseEvent) => {
      window.clearTimeout(nameRest.current);
      // A press by keys (no pointer position) moves focus into the list.
      if (listOpen) setListed(false);
      else showList(event.detail === 0);
    },
    onPointerEnter: (event: React.PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      nameRest.current = window.setTimeout(() => showList(false), 500);
    },
    onPointerLeave: () => window.clearTimeout(nameRest.current),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== "ArrowDown") return;
      event.preventDefault();
      if (listOpen) list.current?.querySelector<HTMLElement>("[tabindex='0']")?.focus();
      else showList(true);
    },
  };
  return { open, listOpen, button, list, group, nameButton };
}

/** Arrow, Home and End keys among a menu's items, wrapping at the ends. */
export function menuKeys(event: KeyboardEvent<HTMLElement>): void {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]")];
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  const to =
    event.key === "ArrowDown"
      ? (at + 1) % items.length
      : event.key === "ArrowUp"
        ? (at - 1 + items.length) % items.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : -1;
  if (to < 0) return;
  event.preventDefault();
  event.stopPropagation();
  items[to]?.focus();
}

/** The pill's slider and the words beside it. */
export function PillRange({
  value,
  min,
  max,
  step,
  label,
  text,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  label: string;
  text: string;
  onChange: (value: number) => void;
}) {
  return (
    <>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
        style={{ "--ambient-fill": `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
      />
      <span className="ambient-volume-percent" aria-hidden="true">
        {text}
      </span>
    </>
  );
}

/** The pill's name button's arrow. */
export function NameArrow({ ref }: { ref?: Ref<SVGSVGElement> }) {
  return (
    <svg ref={ref} width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path
        d="M2.5 4l2.5 2.5L7.5 4"
        stroke="currentColor"
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
