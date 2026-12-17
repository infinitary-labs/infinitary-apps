import type { FmEvent } from "@shared/events";
import { create } from "zustand";
import { useCardSound } from "../cards/playingSound";
import { SpokenConversation } from "./spokenConversation";

export const useSpokenReplies = create<{
  enabled: boolean;
  speaking: boolean;
  canReplay: boolean;
  error: "failed" | "unavailable" | null;
}>(() => ({ enabled: false, speaking: false, canReplay: false, error: null }));

let generation = 0;
let context = { home: false, recording: false, away: true };
let initialized = false;
let enabledRevision = 0;

const conversation = new SpokenConversation(
  (text) => {
    const current = ++generation;
    useSpokenReplies.setState({ speaking: true, canReplay: true, error: null });
    useCardSound.setState({ speech: true });
    void window.infinitary.voice.speakReply(text).then(
      (result) => {
        if (current !== generation) return;
        useCardSound.setState({ speech: false });
        useSpokenReplies.setState({
          speaking: false,
          error: result === "failed" || result === "unavailable" ? result : null,
        });
      },
      () => {
        if (current !== generation) return;
        useCardSound.setState({ speech: false });
        useSpokenReplies.setState({ speaking: false, error: "failed" });
      },
    );
  },
  () => {
    generation += 1;
    useSpokenReplies.setState({ speaking: false });
    useCardSound.setState({ speech: false });
    void window.infinitary.voice.stopReply().catch(() => {});
  },
);

function eligibility(): boolean {
  const sound = useCardSound.getState();
  return (
    useSpokenReplies.getState().enabled &&
    context.home &&
    !context.recording &&
    !context.away &&
    document.hasFocus() &&
    !document.hidden &&
    !sound.playing &&
    !sound.demo &&
    !sound.sound
  );
}

function refreshEligibility(): void {
  const eligible = eligibility();
  conversation.setEligibility(eligible);
  if (!eligible) useSpokenReplies.setState({ canReplay: false });
}

export function updateSpokenContext(next: Partial<typeof context>): void {
  context = { ...context, ...next };
  if (initialized) refreshEligibility();
}

export function initSpokenReplies(): void {
  if (initialized || !window.infinitary.voice?.spokenReplies) return;
  initialized = true;
  window.infinitary.voice.onSpokenReplies((enabled) => {
    enabledRevision += 1;
    useSpokenReplies.setState({ enabled, error: null });
    refreshEligibility();
  });
  window.infinitary.voice.onSpokenReset(() => {
    conversation.disconnect();
    useSpokenReplies.setState({ canReplay: false });
    refreshEligibility();
  });
  const revision = enabledRevision;
  void window.infinitary.voice
    .spokenReplies()
    .then((enabled) => {
      if (enabledRevision !== revision) return;
      useSpokenReplies.setState({ enabled });
      refreshEligibility();
    })
    .catch(() => {});
  let presenceRevision = 0;
  window.infinitary.app.onPresence(({ away }) => {
    presenceRevision += 1;
    updateSpokenContext({ away });
  });
  const seenPresence = presenceRevision;
  void window.infinitary.app
    .presence()
    .then(({ away }) => {
      if (presenceRevision === seenPresence) updateSpokenContext({ away });
    })
    .catch(() => {});
  window.addEventListener("focus", refreshEligibility);
  window.addEventListener("blur", refreshEligibility);
  document.addEventListener("visibilitychange", refreshEligibility);
  useCardSound.subscribe((state, before) => {
    if (
      state.sound !== before.sound ||
      state.playing !== before.playing ||
      state.demo !== before.demo
    )
      refreshEligibility();
  });
}

export function beginSpokenInput(): string | undefined {
  if (!initialized) return undefined;
  const id = crypto.randomUUID();
  conversation.beginInput(id);
  useSpokenReplies.setState({ canReplay: false, error: null });
  return initialized && eligibility() ? id : undefined;
}

export function spokenEvent(event: FmEvent): void {
  if (initialized) conversation.event(event);
}

export function interruptSpokenInput(): void {
  conversation.beginInput("");
  useSpokenReplies.setState({ canReplay: false, error: null });
}

export function stopSpokenReply(): void {
  conversation.stop();
}

export function replaySpokenReply(): void {
  conversation.replay();
}
