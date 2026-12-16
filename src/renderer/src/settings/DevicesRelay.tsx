import { splitDialAddress } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { useEffect, useRef, useState } from "react";
import { Button, Input } from "../design";
import { focusWithRing } from "../design/focus";
import { useHereAs } from "../devices/useFirstMatePlace";
import type { DevicesTabViewProps } from "./devicesState";
import { RELAY_WORDS, relayWayWords, WAYS_WORDS } from "./devicesWords";

/**
 * Over the internet in Settings -> Devices (design skill
 * `components/devices/DevicesTab`, "Over the internet"; docs/relay.md): off
 * until the captain names a relay they run, then where this computer's way
 * out to it stands and how many devices came through it. Use a relay asks
 * for its address in place; Turn off lets it go. Every control is a Tab
 * stop, Enter turns the relay on from its field, Escape anywhere in the
 * question asks nothing, and focus lands on the row's own button once the
 * question closes or the relay goes.
 */
export function RelayWay({
  addresses,
  devices,
  onSetRelay,
}: Pick<DevicesTabViewProps, "addresses" | "devices" | "onSetRelay">) {
  const here = useHereAs();
  const relay = addresses?.relay;
  const [asking, setAsking] = useState(false);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // Which save waits: Turn on's from the question, or Turn off's.
  const [saving, setSaving] = useState<"on" | "off" | null>(null);
  // Focus goes back to the row's own button, Use a relay or Turn off,
  // whichever the row shows once the question closes or an answer comes:
  // the tab draws this computer's answer before `set` goes on, so the row
  // already shows the button for the relay as it now stands.
  const [back, setBack] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Counts once each time the question opens or closes, so an answer knows
  // whether the question that asked it is still the one open.
  const question = useRef(0);
  useEffect(() => {
    if (asking || !back) return;
    // Turn off is disabled while its save waits, and a disabled button takes no focus.
    if (relay && saving === "off") return;
    const act = row.current?.querySelector<HTMLElement>(
      `[data-relay-act="${relay ? "off" : "use"}"] button`,
    );
    if (!act) return;
    setBack(false);
    focusWithRing(act);
  }, [asking, back, saving, relay]);
  const words = relayWayWords(relay, devices.filter((device) => device.throughRelay).length);
  const close = () => {
    question.current += 1;
    setAsking(false);
    setDraft("");
    setProblem(null);
    setBack(true);
  };
  const set = async (at: string | null) => {
    if (!onSetRelay) return;
    const asked = question.current;
    setSaving(at === null ? "off" : "on");
    setProblem(null);
    const taken = await onSetRelay(at);
    setSaving(null);
    if (at === null) {
      if (!taken) setProblem(RELAY_WORDS.notSaved);
      // Its button was disabled while it waited, which let the focus go.
      setBack(true);
      return;
    }
    // An answer to a question put away leaves the focus wherever the person
    // went, and any question they opened since as it is.
    if (question.current !== asked) return;
    if (taken) close();
    else {
      setProblem(RELAY_WORDS.notSaved);
      if (field.current) focusWithRing(field.current);
    }
  };
  return (
    <>
      <div
        ref={row}
        className="fm-devices-row"
        data-device-way="internet"
        data-on={relay ? "yes" : "no"}
        data-relay-state={relay?.state ?? "off"}
      >
        <span className="fm-devices-dot" data-tone={words.dot} />
        <span className="fm-devices-text">
          <span className="fm-devices-name">{WAYS_WORDS.internet}</span>
          {relay && <span className="fm-devices-detail">{relay.at}</span>}
          <span className="fm-devices-summary">{here(words.line)}</span>
          {problem && !asking && (
            <span className="fm-devices-summary" data-tone="warn" role="alert">
              {here(problem)}
            </span>
          )}
        </span>
        {onSetRelay &&
          !asking &&
          (relay ? (
            <span data-relay-act="off">
              <Button
                variant="ghost"
                size="sm"
                disabled={saving === "off"}
                onClick={() => void set(null)}
              >
                {RELAY_WORDS.turnOff}
              </Button>
            </span>
          ) : (
            <span data-relay-act="use">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  question.current += 1;
                  setProblem(null);
                  setAsking(true);
                }}
              >
                {RELAY_WORDS.use}
              </Button>
            </span>
          ))}
        <span className="fm-devices-state" data-tone={words.tone}>
          {words.state}
        </span>
      </div>
      {asking && (
        <form
          className="fm-devices-aside"
          data-device-relay-question=""
          onSubmit={(event) => {
            event.preventDefault();
            const at = draft.trim();
            if (!splitDialAddress(at)) {
              setProblem(RELAY_WORDS.notAddress);
              return;
            }
            void set(at);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
        >
          <label className="fm-devices-question" htmlFor="device-relay">
            {RELAY_WORDS.addressLabel}
          </label>
          <div className="fm-devices-aside-say">{here(RELAY_WORDS.addressHint)}</div>
          {problem && (
            <div className="fm-devices-aside-say" data-tone="warn" role="alert">
              {here(problem)}
            </div>
          )}
          <div className="fm-devices-aside-actions">
            <Input
              ref={field}
              id="device-relay"
              mono
              autoFocus
              autoComplete="off"
              spellCheck={false}
              // i18n-exempt: a sample relay address, a code sample
              placeholder="relay.example.com:47624"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setProblem(null);
              }}
              style={{ flex: 1, minWidth: 220, width: "auto" }}
            />
            <Button type="submit" size="sm" disabled={saving !== null || draft.trim() === ""}>
              {RELAY_WORDS.turnOn}
            </Button>
            <Button variant="ghost" size="sm" type="button" onClick={close}>
              {m.settingsDevicesCancel()}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
