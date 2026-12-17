import { currentLanguage } from "@shared/i18n/current";
import { create } from "zustand";
import { usePresence } from "../ambient/presence";
import { useShellStore } from "../app/store";
import { useCallStore } from "../call/callController";
import { controllerOf } from "../plugins/frames/frameFocus";
import {
  bringIntoView,
  isReadableEntry,
  movedScrollerWithin,
  rangesOf,
  readRegionsOf,
  runsOf,
  shownStageEntry,
} from "./cardFind";
import { useCardSound } from "./playingSound";
import { type ReadSpan, sentencesOf, wordAt } from "./readerText";

/**
 * Reading the card at the front aloud (docs/read-aloud.md): the one reader of
 * the window. While Settings' Read cards aloud switch is on, it reads the
 * shown card's title, body and facts - the words Find in this card reads there,
 * in the same order, and a picture's alt text - a sentence at a time with the computer's own voice, lights the sentence and
 * the word being said, and starts again from the top of each card that
 * comes to the front. A card's page hands out its words and is sent back only
 * offsets, as for Find (`FRAME_FIND_SCRIPT`), from a read of its own, under the
 * highlight names `inf-read` and `inf-read-current`, so Find's marks and
 * Find's read stay as they are.
 */

type WindowPart = {
  kind: "window";
  run: { nodes: Text[]; starts: number[] };
};
type FramePart = {
  kind: "frame";
  frame: HTMLIFrameElement;
  /** The read the frame's marks name; the page keeps it until the reader asks for another. */
  seq: number;
  text: string;
  /** The page's document as read: a revision or a theme swaps it inside the same frame. */
  srcdoc: string;
};
type Part = WindowPart | FramePart;
type Unit = { part: Part; text: string; start: number; end: number };

export type Voice = { id: string; name: string; lang: string };

export type ReaderState = {
  /** idle: switched off; waiting: on, with nothing left to say; reading; paused. */
  phase: "idle" | "waiting" | "reading" | "paused";
  /** The sentence being said, from 0, and how many the card has. */
  index: number;
  count: number;
  /** This computer's voices in the app's language, clearest first; the voice that speaks is `voice`. */
  voices: Voice[];
  voice: string;
  /** Whether this computer can speak at all; false after the voices had time to arrive. */
  available: boolean;
};

export const useReader = create<ReaderState>(() => ({
  phase: "idle",
  index: 0,
  count: 0,
  voices: [],
  voice: "",
  available: true,
}));

// i18n-exempt: the names of voices the system ships, matched against the system's own list and never shown.
const ODD_VOICES = new Set([
  "Albert",
  "Bad News",
  "Bahh",
  "Bells",
  "Boing",
  "Bubbles",
  "Cellos",
  "Fred",
  "Good News",
  "Jester",
  "Junior",
  "Kathy",
  "Organ",
  "Ralph",
  "Superstar",
  "Trinoids",
  "Whisper",
  "Wobble",
  "Zarvox",
]);

/** How long the voices may take to arrive before this computer counts as having none. */
const VOICES_GRACE_MS = 2000;
/** The first look at a card waits this long for its page to be drawn; a page that has not answered is asked again each beat. */
const FIRST_LOOK_MS = 120;
const RETRY_MS = 250;
/** A page still drawing when this long has passed (a try may run one page limit past it) is read without. */
const PAGE_WAIT_MS = 10_000;
/** A scroll event arrives within a frame or two of the scroll that caused it. */
const OWN_SCROLL_MS = 250;

/** The speech service, read at use so a stand-in installed after the window starts is the one used. */
function synth(): SpeechSynthesis | null {
  return typeof window !== "undefined" && "speechSynthesis" in window
    ? window.speechSynthesis
    : null;
}

function grade(voice: SpeechSynthesisVoice): number {
  const named = `${voice.name} ${voice.voiceURI}`;
  return /premium/i.test(named) ? 2 : /enhanced/i.test(named) ? 1 : 0;
}

/** Local voices only, so no word leaves the computer, in the app's language; Premium and Enhanced first. */
export function localVoices(language = currentLanguage()): SpeechSynthesisVoice[] {
  const base = language.toLowerCase().split("-")[0] ?? "";
  return (synth()?.getVoices() ?? [])
    .filter(
      (voice) =>
        voice.localService &&
        voice.lang.toLowerCase().startsWith(base) &&
        !ODD_VOICES.has(voice.name),
    )
    .sort((a, b) => grade(b) - grade(a) || a.name.localeCompare(b.name));
}

/** The voice that speaks: the saved one while this computer has it, else the clearest. */
function chosenVoice(): SpeechSynthesisVoice | null {
  const voices = localVoices();
  const saved = useShellStore.getState().readVoice;
  return voices.find((voice) => voice.voiceURI === saved) ?? voices[0] ?? null;
}

let units: Unit[] = [];
let entryId: string | null = null;
/** The element of that entry, so a card drawn again under the same id is read again. */
let entryNode: HTMLElement | null = null;
let generation = 0;
/** Whether the window scrolls to the word being said; a scroll by the person stops it until a step. */
let following = true;
/** Why the reading is paused on its own, so only that reason resumes it. */
let pausedFor: "other-sound" | null = null;
/** Whether the entry the reader holds had its words to read when it began, so a past card that loads later is read when it arrives. */
let beganReadable = false;
/** A frame's page is being read again after its document changed. */
let rereading = false;
let litPart: Part | null = null;
let voicesSettled = false;

function refreshVoices(): void {
  const voices = localVoices().map((voice) => ({
    id: voice.voiceURI,
    name: voice.name,
    lang: voice.lang,
  }));
  const available = synth() !== null && (voices.length > 0 || !voicesSettled);
  const voice = chosenVoice()?.voiceURI ?? "";
  const was = useReader.getState();
  if (
    available !== was.available ||
    voice !== was.voice ||
    voices.length !== was.voices.length ||
    voices.some((each, i) => each.id !== was.voices[i]?.id)
  )
    useReader.setState({ voices, voice, available });
}

function clearLit(): void {
  const part = litPart;
  litPart = null;
  if (!part) return;
  if (part.kind === "window") {
    CSS.highlights?.delete("inf-read");
    CSS.highlights?.delete("inf-read-current");
    return;
  }
  if (!part.frame.isConnected) return;
  void controllerOf(part.frame)?.findMark(part.seq, [], -1, "inf-read");
}

/** Lights the sentence and, inside it, the word being said; brings the word into sight while following. */
function light(unit: Unit, word: ReadSpan | null): void {
  const { part } = unit;
  if (litPart && litPart !== part) clearLit();
  litPart = part;
  const sentence: ReadSpan = { start: unit.start, end: unit.end };
  if (part.kind === "window") {
    const [whole] = rangesOf(part.run, [sentence]);
    const [lit] = word ? rangesOf(part.run, [word]) : [];
    if (!CSS.highlights || !whole) return;
    const every = new Highlight();
    every.add(whole);
    CSS.highlights.set("inf-read", every);
    const current = new Highlight();
    if (lit) current.add(lit);
    current.priority = 1;
    CSS.highlights.set("inf-read-current", current);
    const range = lit ?? whole;
    const element = range.startContainer.parentElement;
    // A section opens as the first sentence inside it starts, never for its own summary.
    const summary = element?.closest("summary");
    for (let at = element; at; at = at.parentElement)
      if (at instanceof HTMLDetailsElement && !at.open && summary?.parentElement !== at)
        at.open = true;
    if (following && element) {
      const rect = range.getBoundingClientRect();
      bringIntoView(element, rect.top, rect.bottom, true);
    }
    return;
  }
  const controller = controllerOf(part.frame);
  if (!controller) return;
  const send = (seq: number) => {
    const spans: [number, number][] = [[sentence.start, sentence.end]];
    if (word) spans.push([word.start, word.end]);
    return controller.findMark(seq, spans, word ? 1 : -1, "inf-read").then((box) => {
      if (!box || !following || litPart !== part) return;
      const rect = part.frame.getBoundingClientRect();
      const scale = part.frame.offsetWidth ? rect.width / part.frame.offsetWidth : 1;
      const top = rect.top + box.top * scale;
      bringIntoView(part.frame, top, top + box.height * scale, true);
    });
  };
  void send(part.seq);
}

function speak(at: number): void {
  const mine = ++generation;
  const unit = units[at];
  const speech = synth();
  if (!unit || !speech) return;
  // Only a voice that runs on this computer speaks; with none the reader waits for one, silent and not holding the music down.
  const voice = chosenVoice();
  if (!voice) {
    // The card is read again from its start once a voice appears (`follow`).
    leave();
    return;
  }
  useReader.setState({ phase: "reading", index: at, count: units.length });
  const language = currentLanguage();
  const sentence = unit.text;
  const first = wordAt(sentence, 0, language);
  light(unit, first ? { start: unit.start + first.start, end: unit.start + first.end } : null);
  const utterance = new SpeechSynthesisUtterance(sentence);
  utterance.voice = voice;
  utterance.rate = useShellStore.getState().readSpeed;
  utterance.onboundary = (event) => {
    if (mine !== generation || (event.name && event.name !== "word")) return;
    const word = wordAt(sentence, event.charIndex, language);
    if (word) light(unit, { start: unit.start + word.start, end: unit.start + word.end });
  };
  utterance.onend = () => {
    if (mine !== generation) return;
    if (at + 1 < units.length) speak(at + 1);
    else finish();
  };
  utterance.onerror = (event) => {
    if (mine !== generation || event.error === "interrupted" || event.error === "canceled") return;
    pause(null);
  };
  speech.cancel();
  // A speak straight after a cancel can be dropped; a moment's gap is not.
  setTimeout(() => {
    if (mine === generation) speech.speak(utterance);
  }, 60);
}

/** The card is read to its end: the reader stays on and waits for the next card. */
function finish(): void {
  generation += 1;
  clearLit();
  useReader.setState({ phase: "waiting", index: 0 });
}

function pause(reason: "other-sound" | null): void {
  if (useReader.getState().phase !== "reading") return;
  generation += 1;
  synth()?.cancel();
  pausedFor = reason;
  useReader.setState({ phase: "paused" });
}

/** Stops reading at once and forgets the card, as the switch going off does. */
function stop(): void {
  generation += 1;
  synth()?.cancel();
  clearLit();
  units = [];
  hearNoClicks();
  entryId = null;
  entryNode = null;
  pausedFor = null;
  useReader.setState({ phase: "idle", index: 0, count: 0 });
}

function hearNoClicks(): void {
  for (const stopHearing of unhear) stopHearing();
  unhear = [];
}

/**
 * Every sentence of the shown entry's own words, in reading order, with the
 * parts that hold them; `waiting` when a card's page has not answered yet.
 */
async function collect(entry: HTMLElement): Promise<{ found: Unit[]; waiting: boolean }> {
  const language = currentLanguage();
  const found: Unit[] = [];
  let waiting = false;
  const add = (part: Part, text: string) => {
    for (const span of sentencesOf(text, language))
      found.push({ part, text: text.slice(span.start, span.end), ...span });
  };
  // A past card still being fetched is not a card yet; it is waited for like a body still mounting.
  if (!isReadableEntry(entry) && entry.querySelector("[aria-busy='true']")) waiting = true;
  for (const region of readRegionsOf(entry)) {
    // A scripted body draws no page while its mount is pending, and a body still loading draws a placeholder.
    if (region.querySelector("[data-frame-mount-pending],[aria-busy='true']")) waiting = true;
    for (const run of runsOf(region)) {
      if (run instanceof HTMLIFrameElement) {
        const read = await controllerOf(run)?.findRead("inf-read");
        if (!read) {
          waiting = true;
          continue;
        }
        add(
          { kind: "frame", frame: run, seq: read.seq, text: read.text, srcdoc: run.srcdoc },
          read.text,
        );
        continue;
      }
      add({ kind: "window", run }, run.text);
    }
  }
  return { found, waiting };
}

/** Whether a page the reading holds has gone from the window or been given a new document, as when the card is revised or drawn again. */
function pageGone(): boolean {
  return units.some(({ part }) => part.kind === "frame" && !part.frame.isConnected);
}

/** The frames whose document was swapped since their words were read. */
function pagesSwapped(): FramePart[] {
  const swapped: FramePart[] = [];
  for (const { part } of units)
    if (part.kind === "frame" && part.frame.isConnected && part.frame.srcdoc !== part.srcdoc)
      if (!swapped.includes(part)) swapped.push(part);
  return swapped;
}

/**
 * A theme or font change rebuilds a page with the same words: its new read
 * replaces the old and the reading goes on where it was. Words that changed
 * start the card over.
 */
async function reread(entry: HTMLElement, id: string, swapped: FramePart[]): Promise<void> {
  if (rereading) return;
  rereading = true;
  const mine = generation;
  const until = performance.now() + PAGE_WAIT_MS;
  try {
    for (const part of swapped) {
      let read: { seq: number; text: string } | undefined;
      while (!read && performance.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        if (mine !== generation) return;
        read = await controllerOf(part.frame)?.findRead("inf-read");
      }
      if (mine !== generation) return;
      if (!read || read.text !== part.text) {
        void begin(entry, id);
        return;
      }
      part.seq = read.seq;
      part.srcdoc = part.frame.srcdoc;
    }
    const { phase, index } = useReader.getState();
    const unit = units[index];
    if (unit && (phase === "reading" || phase === "paused")) light(unit, null);
  } finally {
    rereading = false;
  }
}

/** Starts the reading of the entry the stage shows, from its first sentence. */
async function begin(entry: HTMLElement, id: string): Promise<void> {
  const mine = ++generation;
  synth()?.cancel();
  clearLit();
  hearNoClicks();
  entryId = id;
  entryNode = entry;
  beganReadable = isReadableEntry(entry);
  following = true;
  pausedFor = null;
  units = [];
  useReader.setState({ phase: "waiting", index: 0, count: 0 });
  const until = performance.now() + PAGE_WAIT_MS;
  for (let tried = 0; ; tried++) {
    // A card's page may not be drawn yet: ask again each beat until every page has answered.
    await new Promise((resolve) => setTimeout(resolve, tried === 0 ? FIRST_LOOK_MS : RETRY_MS));
    if (mine !== generation || !entry.isConnected) return;
    hearNoClicks();
    const { found, waiting } = await collect(entry);
    if (mine !== generation) return;
    if (!waiting || performance.now() >= until) {
      units = found;
      break;
    }
  }
  if (units.length === 0) return;
  for (const unit of units) {
    const part = unit.part;
    if (part.kind !== "frame") continue;
    const stop = controllerOf(part.frame)?.onReadClick((seq, offset) => {
      if (seq === part.seq) readFrom(part, offset);
    });
    if (stop) unhear.push(stop);
  }
  useReader.setState({ count: units.length });
  // Nobody is here, or a voice or clip has the sound, now that the wait is over: hold the card, never speak into it.
  if (usePresence.getState().away) {
    entryId = null;
    entryNode = null;
    return;
  }
  if (otherSound()) {
    useReader.setState({ phase: "paused", index: 0 });
    pausedFor = "other-sound";
    return;
  }
  speak(0);
}

/** What keeps the reader from speaking while it is on: another sound, a call with the first mate, or nobody at the computer. */
function otherSound(): boolean {
  const sound = useCardSound.getState();
  return (
    useShellStore.getState().recording ||
    sound.playing ||
    sound.demo ||
    useCallStore.getState().state !== "idle"
  );
}

/** The card is gone from the main screen: stop, and read whatever comes to the front from its start. */
function leave(): void {
  generation += 1;
  synth()?.cancel();
  clearLit();
  units = [];
  hearNoClicks();
  entryId = null;
  entryNode = null;
  pausedFor = null;
  useReader.setState({ phase: "waiting", index: 0, count: 0 });
}

function follow(): void {
  const { readAloud } = useShellStore.getState();
  if (!readAloud) {
    if (useReader.getState().phase !== "idle") stop();
    return;
  }
  if (useReader.getState().phase === "idle") {
    useReader.setState({ phase: "waiting" });
    refreshVoices();
  }
  const away = usePresence.getState().away;
  const entry = shownStageEntry();
  const id = entry?.getAttribute("data-stage-entry-id") ?? null;
  if (!entry || !id) {
    if (entryId !== null) leave();
    return;
  }
  // A past card that was still loading when the reader looked is read once it has loaded.
  const arrived = !beganReadable && units.length === 0 && isReadableEntry(entry);
  if (id !== entryId || entry !== entryNode || pageGone() || arrived) {
    // Nobody is here, or this computer has no voice to use: nothing starts, and the front card is read once there is.
    if (away || !synth() || !chosenVoice()) {
      if (entryId !== null) leave();
      return;
    }
    void begin(entry, id);
    return;
  }
  const swapped = pagesSwapped();
  if (swapped.length > 0) void reread(entry, id, swapped);
  if (otherSound()) {
    pause("other-sound");
    return;
  }
  const { phase, index } = useReader.getState();
  if (phase === "paused" && pausedFor === "other-sound" && !away) {
    pausedFor = null;
    speak(index);
  }
}

/** Pause, or carry on from the sentence it stopped at. */
export function toggleReaderPause(): boolean {
  const { phase, index } = useReader.getState();
  if (phase === "reading") pause(null);
  else if (phase === "paused") speak(index);
  else return false;
  return true;
}

/** One sentence on or back; the card follows the voice again. */
export function stepReader(by: 1 | -1): boolean {
  const { phase, index } = useReader.getState();
  if (phase !== "reading" && phase !== "paused") return false;
  const to = Math.max(0, Math.min(units.length - 1, index + by));
  following = true;
  if (phase === "reading") speak(to);
  else {
    useReader.setState({ index: to });
    const unit = units[to];
    if (unit) light(unit, null);
  }
  return true;
}

/** Reads the current sentence again with the speed or voice just chosen. */
function sayAgain(): void {
  if (useReader.getState().phase === "reading") speak(useReader.getState().index);
}

/** Starts reading at the sentence holding `offset` of a part, as a click on its words asks. */
function readFrom(part: Part, offset: number): void {
  const { phase } = useReader.getState();
  // After the last sentence the reader waits with the card's words still held; a click starts it again.
  if (phase === "idle") return;
  const at = units.findIndex((unit) => unit.part === part && unit.end > offset);
  if (at < 0) return;
  following = true;
  speak(at);
}

/** A click on one of the window's own words, as an offset into its part. */
function readFromWindowClick(event: MouseEvent): void {
  if (event.target instanceof Element && event.target.closest(CLICKABLE)) return;
  if (String(window.getSelection?.() ?? "")) return;
  const caret = document.caretRangeFromPoint?.(event.clientX, event.clientY);
  if (!caret) return;
  for (const unit of units) {
    const part = unit.part;
    if (part.kind !== "window") continue;
    const at = part.run.nodes.indexOf(caret.startContainer as Text);
    if (at < 0) continue;
    readFrom(part, (part.run.starts[at] ?? 0) + caret.startOffset);
    return;
  }
}

/** What a click acts on in its own right, never a place to start reading. */
const CLICKABLE = "a,button,summary,input,select,textarea,label,[role=button]";

let unhear: (() => void)[] = [];

let started = false;

/** Follows the switch, the speed and voice, the card at the front, other sounds and presence; call once the saved look is read. */
export function followCardReader(): void {
  if (started) return;
  started = true;
  const speech = synth();
  speech?.addEventListener?.("voiceschanged", () => {
    refreshVoices();
    follow();
  });
  setTimeout(() => {
    voicesSettled = true;
    refreshVoices();
  }, VOICES_GRACE_MS);
  let queued = false;
  const soon = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      follow();
    });
  };
  // The stage marks its shown entry and its card; a new card at the front moves either.
  new MutationObserver(soon).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-stage-entry", "data-stage-entry-id", "srcdoc"],
  });
  // The card's body scrolls inside the window, so a wheel, key or scrollbar over its page
  // reaches only the page; its own scroll is where the person's shows. The window's own
  // moves of a scroller (the reader's, a restored place, a held anchor) are not the person's.
  document.addEventListener(
    "scroll",
    (event) => {
      if (movedScrollerWithin(OWN_SCROLL_MS)) return;
      if (event.target instanceof Element && event.target.closest("[data-stage-entry='shown']"))
        following = false;
    },
    { capture: true, passive: true },
  );
  document.addEventListener("click", readFromWindowClick);
  useShellStore.subscribe((state, previous) => {
    if (state.readAloud !== previous.readAloud || state.recording !== previous.recording) soon();
    if (state.language !== previous.language) {
      refreshVoices();
      soon();
    }
    if (state.readSpeed !== previous.readSpeed || state.readVoice !== previous.readVoice) {
      refreshVoices();
      sayAgain();
    }
  });
  useCardSound.subscribe(soon);
  useCallStore.subscribe((state, previous) => {
    if ((state.state === "idle") !== (previous.state === "idle")) soon();
  });
  usePresence.subscribe((state, previous) => {
    if (state.away !== previous.away) soon();
  });
  refreshVoices();
  soon();
}
