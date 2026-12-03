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
 * stop, Enter turns the relay on from its field, and Escape there asks
 * nothing.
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
  const [saving, setSaving] = useState(false);
  // Where focus goes back to once the question closes, when a key or a click opened it.
  const [back, setBack] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asking || !back) return;
    setBack(false);
    const act = row.current?.querySelector<HTMLElement>("[data-relay-act] button");
    if (act) focusWithRing(act);
  }, [asking, back]);
  const words = relayWayWords(relay, devices.filter((device) => device.throughRelay).length);
  const close = () => {
    setAsking(false);
    setDraft("");
    setProblem(null);
    setBack(true);
  };
  const set = async (at: string | null) => {
    if (!onSetRelay) return;
    setSaving(true);
    const taken = await onSetRelay(at);
    setSaving(false);
    if (!taken) {
      setProblem(RELAY_WORDS.notSaved);
      return;
    }
    if (at !== null) close();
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
        </span>
        {onSetRelay &&
          !asking &&
          (relay ? (
            <span data-relay-act="off">
              <Button variant="ghost" size="sm" disabled={saving} onClick={() => void set(null)}>
                {RELAY_WORDS.turnOff}
              </Button>
            </span>
          ) : (
            <span data-relay-act="use">
              <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>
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
        >
          <label className="fm-devices-question" htmlFor="device-relay">
            {RELAY_WORDS.addressLabel}
          </label>
          <div className="fm-devices-aside-say">{RELAY_WORDS.addressHint}</div>
          {problem && (
            <div className="fm-devices-aside-say" data-tone="warn" role="alert">
              {problem}
            </div>
          )}
          <div className="fm-devices-aside-actions">
            <Input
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
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                close();
              }}
              style={{ flex: 1, minWidth: 220, width: "auto" }}
            />
            <Button type="submit" size="sm" disabled={saving || draft.trim() === ""}>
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
