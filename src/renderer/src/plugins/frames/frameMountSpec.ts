import type { CardAnswer } from "@shared/cardAnswers";
import type { CardWidth } from "@shared/cardWidth";
import type {
  FrameAnnotationTarget,
  FrameAnswers,
  FrameBox,
  FrameDemo,
  FrameEntryPoint,
  FrameEntryRef,
  FrameLog,
  FramePicture,
  FrameQuestioned,
  FrameSound,
  FrameTaskPoint,
  HostMessage,
} from "@shared/plugins/bridge";
import type { ReadGrant } from "@shared/plugins/frameReads";
import type { FrameBirthSpec } from "./frameBirth";
import type { FrameCaptureSpec } from "./frameCapture";
import type { LiveRead } from "./frameSubscriptions";
import type { FramePage } from "./pageSettling";

/** What a mount gives `FrameController` to describe its frame's capabilities, callbacks and pushed state. */

export type FramePort = {
  post: (message: HostMessage, transfer?: Transferable[]) => void;
};

/** A box the chrome holds over a document's top right (`FrameMountSpec.inset`). */
export type FrameInset = { width: number; height: number };

type DocumentSpec = FrameBirthSpec & FrameCaptureSpec;

/** What starts cursor or visual mode in a document; `top` and `page` are what of it is in view. */
export type VisualStart = {
  mode?: "cursor" | "visual";
  vim: boolean;
  top: number;
  page: number;
  initialMove?: string;
  atWordsEnd?: boolean;
};

/** How a maximized card's body lays out: a centered reading column, or a preview's own measure. */
export type Maximized = "reading" | "preview";

export type FrameMountSpec = DocumentSpec & {
  pluginId: string;
  onAnnotation?: (
    target: FrameAnnotationTarget,
    box: FrameBox,
    focusComment: boolean,
    keys: boolean,
  ) => void;
  onPointExit?: () => void;
  /** Visual mode ended in the frame (docs/keyboard.md, "Selecting words by keys"). */
  onVisualExit?: () => void;
  /** The document visual or cursor mode could be on is gone, and no start waits for the next one. */
  onVisualGone?: () => void;
  /** Visual or cursor mode moved to this box, in the document. */
  onVisualMoved?: (box: {
    top: number;
    height: number;
    mode?: "cursor" | "visual";
    options?: number;
    field?: boolean;
    focus?: "frame" | "buttons" | "card";
    carry?: boolean;
  }) => void;
  /**
   * The mount already holds the document that replaces the one drawn, as a
   * card body does whose markup changed before its first load was in.
   */
  superseded?: boolean;
  /** The selection a Copy and Annotate offer was shown for is gone. */
  onSelectionCleared?: () => void;
  /** The captain pressed inside the frame's annotated document. */
  onPointerDown?: () => void;
  /**
   * A mouse drag-selection began (`true`), moved while held (`true` with `point` in the frame's viewport), or ended
   * (`false`) in the frame's document.
   */
  onSelecting?: (on: boolean, point?: { x: number; y: number }) => void;
  revision?: { offerId: string; starts: readonly number[] };
  /** Read-catalog names the plugin declared (its manifest's capabilities.reads). */
  reads: readonly string[];
  /** What the host adds to the plugin's reads from its grant (the views `sql` reaches). */
  grant?: ReadGrant;
  /** Action ids the mount declared (a card's actions; none for a section). */
  actions: readonly string[];
  /**
   * The gesture, and where the frame was when it made it: only the host
   * knows the iframe's place in the window, so anything it must position
   * against a frame's own contents (a panel's crew summary, which sits
   * beside the one row it rests on) needs the rect here to turn frame
   * coordinates into window ones.
   *
   * Its answer, when it is plain data, goes back to the frame as the
   * action's result (a panel's `cards.emit` answers the card's id). A mount
   * (`FrameMount`) adds the page that made it, for an answer that depends on
   * whether that page holds focus (`../panelActions.ts`) or has drawn what it
   * asked for (`../panelRail.ts`).
   */
  onAction: (actionId: string, value: unknown, frame?: DOMRect, page?: FramePage) => unknown;
  /**
   * The page's height, measured at a width: a reading at width 0 is never passed on. Until
   * `initialized`, a page can report the height of only the part it has read so far.
   */
  onResize?: (height: number, initialized: boolean) => void;
  /** Beside each `onResize`: the width a card's facts take on one line, or none when they need more lines. */
  onFactsLine?: (width: number | undefined) => void;
  /** Whether the page scrolls a list of its own, with each reading of its height. */
  onScrollsItself?: (scrolls: boolean) => void;
  onInteraction?: () => void;
  /**
   * A press began in the frame, by pointer or key, as its bridge says.
   * The frame's own script could say it too: whether it was the captain's
   * is the caller's call (`whenFrameHeld`). A mount (`FrameMount`) adds the
   * frame it began in.
   */
  onPressed?: (frame?: HTMLIFrameElement | null) => void;
  onLiveChange?: () => void;
  onLink?: (href: string) => void;
  /**
   * A press on a `data-inf-draft` control in the frame's current document:
   * the words to start the message box with. Whether the press was the
   * captain's own is the caller's call, as a link's is.
   */
  onDraft?: (text: string, starter?: import("@shared/welcome").WelcomeStarter) => void;
  /**
   * A picture in the frame was clicked (card pictures, phase 3): the
   * pictures of its group as the frame saw them, and which one. The
   * envelope is checked here; which sources may be shown is the caller's
   * call (`viewablePictures`). `asked` says the body's own script asked
   * for the drawing (`inf.picture`) rather than a press landing on it.
   */
  onImage?: (
    index: number,
    pictures: FramePicture[],
    frame?: HTMLIFrameElement | null,
    asked?: boolean,
  ) => void;
  /**
   * A demo's Play button or poster was pressed (docs/card-authoring.md
   * "Demo recordings"): the recording's served name, its poster and caption
   * as the frame saw them, and whether to play. Which recordings may play is
   * the caller's call (the card's own, `isPlayableDemoSource`).
   */
  onDemo?: (demo: FrameDemo, frame?: HTMLIFrameElement | null) => void;
  /**
   * A press on a kept proof log's line (docs/card-authoring.md "Proof logs"):
   * its served name, the line's words and the size the host wrote. Which logs
   * may open is the caller's call (the card's own, `logSources`).
   */
  onLog?: (log: FrameLog, frame?: HTMLIFrameElement | null) => void;
  /**
   * A press on a sound clip's Listen button (docs/card-authoring.md "Sound
   * clips"): its served name, caption and length. Whether it plays is the
   * caller's call (the card's own, `soundSources`); a mount without it draws
   * no Listen button.
   */
  onSound?: (sound: FrameSound) => void;
  /**
   * The task keys a card body or a task's record writes that name recorded
   * tasks (FI3-594, FI3-1271): pushed to every document after its `ready`
   * and again on every change, so the bridge links each one. A mount
   * without them links nothing.
   */
  taskKeys?: readonly string[];
  /**
   * A card body's mount: the bridge links the addresses its words write
   * (INF-7045), where a panel's words stay as written.
   */
  addresses?: true;
  /**
   * The captain's Private sites list as the window heard it from the home,
   * for a mount with `addresses`: the bridge links plain http to a name it
   * covers (src/shared/linkify.ts). Pushed after `keys` and on every change.
   */
  privateSites?: readonly string[];
  /**
   * The one of those keys a rest elsewhere in the window lights (INF-237),
   * or null: pushed with the keys and again to every new document.
   */
  litKey?: string | null;
  /**
   * A gesture on a linked key (`FrameTaskPoint`). Only for a key this
   * mount's document was told, so a frame can point at no task its body
   * does not name. A mount (`FrameMount`) adds the frame the key is in.
   */
  onTask?: (point: FrameTaskPoint, frame?: HTMLIFrameElement | null) => void;
  /**
   * The knowledge entries a card body names that the window reads
   * (docs/knowledge.md, "References in an answer"), with the words each
   * reference is read by: pushed like the task keys, so the bridge links
   * each one. A mount without them links none.
   */
  entryRefs?: readonly FrameEntryRef[];
  /**
   * A gesture on a linked reference (`FrameEntryPoint`). Only for an entry,
   * and a direction's revision, this mount's document was told, so a frame can
   * open and rest on nothing its body does not name.
   */
  onEntry?: (point: FrameEntryPoint) => void;
  /**
   * An Escape nothing in a card body used (docs/keyboard.md, "Cards and
   * frames"): the document asks to be left for its card. Only a mount that
   * hears it is told to send it, and only its current document is heard;
   * whether focus moves is the host's call.
   */
  onEscape?: () => void;
  /**
   * The body's own Enter or Shift+Enter stepped through its questions
   * (docs/keyboard.md, "Moving between a card's questions"): where it went.
   */
  onQuestioned?: (where: FrameQuestioned) => void;
  /**
   * A part of the body asked to open full screen (`inf.expand`), or, in the
   * full-screen copy, said where it stands: which `[data-inf-expand]` part,
   * and its state as JSON. Only a mount that offers it tells the frame so.
   */
  onExpand?: (index: number, state: string) => void;
  /** An unused key offered by the document; the mount checks focus before forwarding it. */
  onKey?: (press: import("@shared/keyboard").KeyPress) => void;
  /** Display only; undefined forgets the document's last report. */
  onTyping?: (typing: boolean | undefined) => void;
  /**
   * The send key the document offers back, asking to send or not; the mount
   * hands it to the main process, which alone says whether it sends.
   */
  onSend?: (press: import("@shared/keyboard").KeyPress, asks: boolean) => void;
  /**
   * A card body's send key from one of its questions that the main process
   * said was the person's own press (docs/keyboard.md, "Moving between a
   * card's questions"); a mount without it offers the key back asking nothing.
   */
  onQuestionSend?: () => void;
  /** Display only: whether focus rests on a named question; undefined forgets it. */
  onAsking?: (asking: boolean | undefined) => void;
  /**
   * Whether the document draws a personal detail a press showed (docs/private-details.md); false too when the
   * document goes. The mount checks focus before taking a true.
   */
  onPrivateShown?: (document: string, shown: boolean) => void;
  /** The document's Esc hid the details a press showed there; the mount checks focus before hiding the rest. */
  onPrivateHide?: () => void;
  /**
   * View state pushed down to the frame, re-pushed on every document birth
   * (`inf.state` / `inf.onState`). Host-owned and not app data: the now
   * panel's selected row is the shell's, because the shell owns the pane
   * docked beside it.
   */
  state?: unknown;
  /**
   * A card's shown size (`data-width` in its document), pushed after every
   * `ready` and on every change, the way the theme is. Only a card's frame
   * carries one; the bridge caps full-width drawings only in a frame told it.
   */
  width?: CardWidth;
  /**
   * The card is maximized, its body read as prose or as a preview: pushed
   * with the width as the document's `data-inf-maximized`.
   */
  maximized?: Maximized;
  /**
   * The box the card's chrome holds over the top right of the document, in
   * CSS pixels from its top and right edges (a merge card's risk chart,
   * docs/card-authoring.md "The risk chart"): the bridge sets it as
   * `--inf-inset-width` and `--inf-inset-height`, which the frame stylesheet's
   * `[data-inf-inset]` spacer keeps clear. Pushed after every `ready` and on
   * every change, the way the width is.
   */
  inset?: FrameInset;
  /**
   * Whether the window cuts off the card a fact strip stands on: the bridge
   * then keeps the strip on one line (docs/card-authoring.md, "The fact
   * strip"). Pushed the way the inset is.
   */
  factsCut?: boolean;
  /**
   * The document's markup, refreshed in place (FI3-1093): pushed after every
   * `ready` and on every change, and the bridge rewrites only what differs,
   * so a node the refresh leaves alone - the link under a press - stays. Only
   * a card's fact strip carries it; its document is never rebuilt for it.
   */
  markup?: string;
  /**
   * The store slice this mount may reach (one plugin vehicle, Phase A item
   * 4): the extension id the HOST bound, never one the frame names, and for
   * a page drawn for a crewmate's build its draft's own slice (`draft`).
   * Absent, the `store` verb is refused.
   */
  store?: { extensionId: string; draft?: true };
  /**
   * The data files the mount's own body names (docs/card-authoring.md, "Data
   * by reference"): the minted names its `<script type="application/json"
   * src>` blocks carry, read from the body the host checked. The `data` verb
   * answers only these; absent, it is refused.
   */
  data?: ReadonlySet<string>;
  /**
   * The binary files the mount's own body names (docs/card-authoring.md,
   * "Code and binary files by reference"), by minted name. The `bytes` verb
   * answers only these; absent, it is refused.
   */
  binary?: ReadonlySet<string>;
  /**
   * Arms the frame watchdog (WI-16): from `expectDocument` or `ready` on, the
   * controller ticks every FRAME_WATCHDOG_INTERVAL_MS, and a frame that is
   * not born or leaves FRAME_WATCHDOG_MISSES pings in a row unanswered - its
   * event loop wedged by a runaway script - is reported once. The caller
   * tears the frame down. Misses are not counted while `paused` says the
   * page is hidden, or while the main process has not answered `askMain`
   * (`armWatchdog` says how a ping is judged against its answers).
   */
  onUnresponsive?: () => void;
  /**
   * Called as the mount ends, with the reads its page held live and their
   * last values: a panel's page let go out of sight is born again when one
   * of them would deliver something new (docs/ui-plugins.md, "A panel let go").
   */
  onEnd?: (reads: LiveRead[]) => void;
  /**
   * Called once per document of a watchdog-armed mount, when it has
   * answered FRAME_WATCHDOG_MISSES of the watchdog's pings in a row: as
   * long a run of answers as the run of misses that stops a page. A mount
   * that reloads a stopped page on its own takes it as that reload having
   * worked (INF-3798).
   */
  onSteady?: () => void;
  /**
   * A card body's form (inline decisions, contract 4.22): the host tells
   * every document of the mount to watch its named controls, handing it the
   * shell's draft to reapply by name (`fill`), and hears each reading. A
   * mount without it - a panel, a section - never has its controls read.
   */
  form?: {
    fill: () => CardAnswer[] | undefined;
    onAnswers: (answers: FrameAnswers) => void;
    onDocumentChange?: () => void;
    /**
     * A past card's body (FI3-579): the document fills the draft, then
     * disables every control it holds and any that arrive later, except a
     * demo's Play button, which only opens the viewer.
     */
    readOnly?: true;
  };
};
