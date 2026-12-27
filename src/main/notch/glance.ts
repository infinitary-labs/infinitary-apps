import { onLanguageChange } from "@shared/i18n/current";
import type { PhonePushGlance } from "@shared/phonePush";
import { app, BrowserWindow, powerMonitor, screen } from "electron";
import { markNotchWindow, personWindows } from "../windows";
import { fullScreenWindow } from "../windowsFront";
import { cameraOn } from "./guides";
import { glancePage, readSignal } from "./page";
import {
  type Camera,
  coversDisplay,
  macMenuBarHidden,
  type Placement,
  placeGlance,
} from "./placement";
import { glanceShows, type Pop, PopQueue } from "./state";
import { glanceView } from "./view";

/** What the glance asks of the rest of the app. */
export type GlanceEnv = {
  platform: "darwin" | "win32";
  rightToLeft(): boolean;
  /** An Infinitary window of the app is in front. */
  appInFront?(): boolean;
  /** The card overlay is up: the glance holds its list open then. */
  overlayUp(): boolean;
  onOverlay(listener: () => void): void;
  /**
   * A pop or a card row: the card overlay on that card, whether or not its key is on.
   * A pop is about a card of the first mate its notification was from, which the window may not
   * show now: `opening` is what that notification's own click does first, showing that first mate.
   */
  openCard(
    cardId: string,
    opening?: (then?: (restarted: boolean) => void | Promise<void>) => Promise<boolean>,
    fromPop?: boolean,
  ): void;
  /** Windows: runs `run` when the window in front may have changed what fills a display, until the answer is called (`watchFront`). */
  watchFront?(run: () => void): () => void;
  /** Mac: runs `run` when the active Space changes, which is how another app starts or ends full screen; the answer stops it. */
  watchSpace?(run: () => void): () => void;
  /** Mac: reads the window list once; the answer says whether the system hides the menu bar over a display's top strip, which the work area cannot say on a notched display. */
  menuBarShields?(): (strip: { x: number; y: number; width: number; height: number }) => boolean;
  /** The display the call's chip is on, if it is up: the glance keeps off it (docs/glance.md, "Hidden"). */
  chipDisplay?(): number | undefined;
  /** A pop took the place of a notification about this card: the card overlay's key opens it (docs/card-overlay.md, "Which card it shows"). */
  noticed(cardId: string): void;
  /** A working row: the window on that task. */
  openTask(taskId: string): void;
};

type Panel = {
  placement: Placement;
  win: BrowserWindow;
  pops: PopQueue;
  ready: boolean;
  shown: boolean;
};

let popCount = 0;

/** How long after a Space change the displays are read a second time, once the change has settled. */
const SPACE_SETTLE_MS = 1200;

const EMPTY: PhonePushGlance = { at: 0, waiting: 0, working: 0, open: 0, cards: [], tasks: [] };

/**
 * The glance (docs/glance.md): one frameless window per display at the top
 * centre, drawn only while there is something to say. It redraws on a board
 * or card change, a display change, a switch, a focus change, a lock, a pop
 * or, on Windows, a change of the window in front or, on a Mac, of the active Space, and keeps
 * no poll: a Space change is read again once, a moment later, as it settles.
 */
export class NotchGlance {
  private glance: PhonePushGlance = EMPTY;
  private on = false;
  private camera: Camera | undefined;
  private locked = false;
  private placements = new Map<number, Placement>();
  private panels = new Map<number, Panel>();
  private reading = 0;
  private watching: (() => void) | undefined;
  private spaceWatch: (() => void) | undefined;
  private spaceLater: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly env: GlanceEnv) {
    const again = () => this.paintAll();
    app.on("browser-window-focus", again);
    app.on("browser-window-blur", again);
    powerMonitor.on("lock-screen", () => {
      this.locked = true;
      this.clearPops();
      this.paintAll();
    });
    powerMonitor.on("unlock-screen", () => {
      this.locked = false;
      this.paintAll();
    });
    onLanguageChange(again);
    env.onOverlay(again);
    const place = () => void this.place();
    screen.on("display-added", place);
    screen.on("display-removed", place);
    screen.on("display-metrics-changed", place);
    // Quit closes the windows, and what that changes would draw a new one that keeps the app running.
    app.on("before-quit", () => this.dispose());
  }

  /** This computer's switch changed, or was read at start. */
  setOn(on: boolean): void {
    if (this.on === on) return;
    this.on = on;
    if (!on) this.clearPops();
    this.watchSpace();
    void this.place();
  }

  /** The newest glance of what the shown first mate has. */
  update(glance: PhonePushGlance): void {
    this.glance = glance;
    this.paintAll();
  }

  /** Something the drawn words or placement depend on changed, such as the call's chip or the personal-details switch. */
  redraw(): void {
    this.paintAll();
  }

  /** The window shows another first mate: the rows drawn are the old one's, so none stays clickable until a read of the new. */
  forget(): void {
    this.update(EMPTY);
  }

  /**
   * A new card's notification words. Takes them for a pop, and says so, when
   * this computer's glance would show: the system notification is not posted
   * then. Shown on the display under the pointer. A pop that is dropped before
   * the page ever drew it calls `lost`, which posts the notification after all.
   */
  pop(
    notice: {
      title: string;
      /** The first mate it is from, when a person keeps several (the notification's subtitle). */
      subtitle?: string | undefined;
      body: string;
      cardId?: string | undefined;
      opening?:
        | ((then?: (restarted: boolean) => void | Promise<void>) => Promise<boolean>)
        | undefined;
    },
    lost: () => void,
  ): boolean {
    if (this.disposed || !this.on || !notice.cardId) return false;
    const point = screen.getCursorScreenPoint();
    const id = screen.getDisplayNearestPoint(point).id;
    let took = false;
    this.pass(() => {
      if (!this.placements.has(id) || !this.shows(id, true)) return;
      took = true;
    });
    if (!took) return false;
    const [firstLine = ""] = notice.body.split("\n");
    const pop: Pop = {
      seq: ++popCount,
      cardId: notice.cardId,
      opening: notice.opening,
      title: notice.title,
      ...(notice.subtitle ? { subtitle: notice.subtitle } : {}),
      body: firstLine,
      lost,
    };
    this.panel(id).pops.add(pop);
    this.env.noticed(notice.cardId);
    this.paint(id);
    return true;
  }

  dispose(): void {
    this.disposed = true;
    // A display read still on its way places nothing.
    this.reading += 1;
    this.watching?.();
    this.watching = undefined;
    this.spaceWatch?.();
    this.spaceWatch = undefined;
    clearTimeout(this.spaceLater);
    this.clearPops();
    for (const { win } of this.panels.values()) if (!win.isDestroyed()) win.destroy();
    this.panels.clear();
  }

  private clearPops(): void {
    for (const panel of this.panels.values()) this.drop(panel);
  }

  /** Lets go of every pop a panel owes; one the page never drew posts its notification instead. */
  private drop(panel: Panel): void {
    for (const pop of panel.pops.clear()) if (!pop.seen) pop.lost?.();
  }

  /**
   * Windows says when another window takes the front or the one in front
   * moves or resizes, which is how a program starts or ends full screen: the
   * glance listens while it has something to say, and with nothing on screen
   * it listens to nothing (docs/glance.md, "On Windows").
   */
  private watch(): void {
    if (this.disposed || this.env.platform !== "win32") return;
    // Wanted while the glance has something to say, even when a program that holds the screen hides it: it must come back when that program ends.
    const wanted = this.on && (this.glance.working > 0 || this.glance.open > 0);
    if (wanted && !this.watching) {
      this.watching = this.env.watchFront?.(() => this.recheck());
    } else if (!wanted && this.watching) {
      this.watching();
      this.watching = undefined;
    }
  }

  /** Whether this display shows no glance now. A display that owes a pop shows whatever the counts say: the new card's own push has yet to raise them. */
  private hidden(displayId: number): boolean {
    return !this.shows(displayId, this.panels.get(displayId)?.pops.current() !== undefined);
  }

  /** Whether the glance would show on this display, with the counts taken as nonzero when `counted`. */
  private shows(displayId: number, counted: boolean): boolean {
    const display = screen.getAllDisplays().find((each) => each.id === displayId);
    if (!display) return false;
    const facts = {
      on: this.on,
      working: counted ? 1 : this.glance.working,
      waiting: counted ? 1 : this.glance.open,
      // A window a person uses, not the card overlay's panel: the panel holds the glance open and never hides it.
      appInFront: this.env.appInFront?.() ?? personWindows().some((win) => win.isFocused()),
      locked: this.locked,
    };
    // The call's chip sits at the same top centre and window level: this display shows the system notification instead.
    if (this.env.chipDisplay?.() === displayId) return false;
    // The native read waits until nothing else already hides the glance.
    if (!glanceShows({ ...facts, displayCovered: false })) return false;
    return !(this.env.platform === "darwin"
      ? macMenuBarHidden(display, () => this.shielded(display))
      : this.covered(display));
  }

  /** The window list as the last event read it; a redraw never reads it again. */
  private shield: ReturnType<NonNullable<GlanceEnv["menuBarShields"]>> | undefined;

  /** A Mac says when the active Space changes, which is how another app starts or ends full screen: only while the switch is on, the list is read then and once more as the Space settles. */
  private watchSpace(): void {
    if (this.disposed) return;
    if (this.on && this.notched() && !this.spaceWatch) {
      this.spaceWatch = this.env.watchSpace?.(() => {
        this.readShield();
        this.recheck();
        clearTimeout(this.spaceLater);
        this.spaceLater = setTimeout(() => {
          this.readShield();
          this.recheck();
        }, SPACE_SETTLE_MS);
      });
    } else if (!this.on || !this.notched()) {
      this.spaceWatch?.();
      this.spaceWatch = undefined;
      clearTimeout(this.spaceLater);
      this.shield = undefined;
    }
  }

  /** Only a Mac with a camera housing on its built-in display listens for Space changes. */
  private notched(): boolean {
    return this.env.platform === "darwin" && this.camera !== undefined && this.camera.top > 0;
  }

  /** Whether the built-in display has its menu bar strip in the work area: with none, the work area already says hidden. */
  private reserved(): boolean {
    const built = screen.getAllDisplays().find((each) => each.internal);
    return built !== undefined && built.workArea.y - built.bounds.y > 0;
  }

  /** Reads the window list only with the switch on, a camera housing and a reserved strip; otherwise forgets the last read, and the listener stays so the read resumes when the strip returns. */
  private readShield(): void {
    this.shield =
      this.on && this.notched() && this.reserved() ? this.env.menuBarShields?.() : undefined;
  }

  /** Whether the system hides the menu bar over this display: only a display with a camera housing asks, as the others keep the work area alone. */
  private shielded(display: Electron.Display): boolean {
    const strip = display.workArea.y - display.bounds.y;
    if (!this.shield || !display.internal || !this.camera || this.camera.top <= 0 || strip <= 0)
      return false;
    return this.shield({ ...display.bounds, height: strip });
  }

  private front: { rect: ReturnType<typeof fullScreenWindow> } | undefined;
  private passing = false;
  /** One native read of the front window serves every display in a pass, however many it checks. */
  private pass(run: () => void): void {
    const outer = this.passing;
    this.passing = true;
    if (!outer) this.front = undefined;
    try {
      run();
    } finally {
      this.passing = outer;
      if (!outer) this.front = undefined;
    }
  }

  /** Whether a full-screen program fills this display, and so only this one. */
  private covered(display: Electron.Display): boolean {
    if (this.passing && !this.front) this.front = { rect: fullScreenWindow() };
    const sample = this.passing && this.front ? this.front : { rect: fullScreenWindow() };
    const program = sample.rect;
    if (!program) return false;
    const screenBounds = screen.dipToScreenRect(null, display.bounds);
    return coversDisplay(
      {
        x: program.left,
        y: program.top,
        width: program.right - program.left,
        height: program.bottom - program.top,
      },
      screenBounds,
    );
  }

  private async place(): Promise<void> {
    if (this.disposed) return;
    const reading = ++this.reading;
    const displays = this.on ? screen.getAllDisplays() : [];
    const builtIn = this.env.platform === "darwin" && displays.find((display) => display.internal);
    const camera = builtIn ? await cameraOn(builtIn.id) : undefined;
    if (reading !== this.reading) return;
    this.camera = camera;
    this.readShield();
    this.watchSpace();
    this.placements = placeGlance(displays, this.env.platform, this.camera);
    for (const [id, panel] of this.panels) {
      const next = this.placements.get(id);
      if (next && next.layout === panel.placement.layout) {
        panel.placement = next;
        // The window and the bar the page draws in it move together.
        if (!panel.win.isDestroyed()) {
          panel.win.setBounds(next.window);
          if (panel.ready) this.sizeBar(panel);
        }
      } else {
        this.drop(panel);
        if (!panel.win.isDestroyed()) panel.win.destroy();
        this.panels.delete(id);
      }
    }
    this.paintAll();
  }

  /**
   * The Windows watch's tick: only a display whose being hidden has changed is touched, so a
   * glance that stays as it is is never redrawn, which would reset a hover or a pop's countdown.
   */
  private recheck(): void {
    this.pass(() => {
      for (const id of this.placements.keys()) {
        const panel = this.panels.get(id);
        if (panel?.shown !== !this.hidden(id)) this.paint(id);
      }
    });
  }

  private paintAll(): void {
    this.pass(() => {
      for (const id of this.placements.keys()) this.paint(id);
      for (const [id, panel] of this.panels) {
        if (this.placements.has(id)) continue;
        this.drop(panel);
        if (!panel.win.isDestroyed()) panel.win.hide();
        panel.shown = false;
      }
    });
    this.watch();
  }

  /** Tells the loaded page where its bar sits and how big it is inside the window, as the display now has it. */
  private sizeBar(panel: Panel): void {
    const { bar, window } = panel.placement;
    const geometry = {
      x: bar.x - window.x,
      width: bar.width,
      height: bar.height,
      window: window.width,
    };
    void panel.win.webContents
      .executeJavaScript(`window.place(${JSON.stringify(geometry)})`)
      .catch(() => undefined);
  }

  private panel(id: number): Panel {
    const have = this.panels.get(id);
    if (have) return have;
    const placement = this.placements.get(id);
    if (!placement) throw new Error("glance: no placement for the display");
    const windows = this.env.platform === "win32";
    const win = new BrowserWindow({
      ...placement.window,
      type: windows ? "toolbar" : "panel",
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      focusable: false,
      // macOS otherwise keeps a window below the menu bar, where the camera housing is.
      enableLargerThanScreen: true,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    markNotchWindow(win);
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    // Out of Mission Control (macOS); the toolbar type keeps it out of the taskbar and Alt+Tab.
    if (!windows) win.setHiddenInMissionControl(true);
    if (windows) win.setShape([]);
    else win.setIgnoreMouseEvents(true, { forward: true });
    const panel: Panel = { placement, win, pops: new PopQueue(), ready: false, shown: false };
    this.panels.set(id, panel);
    win.webContents.on("console-message", (event) => this.heard(id, event.message));
    win.once("closed", () => {
      this.drop(panel);
      if (this.panels.get(id) === panel) this.panels.delete(id);
      this.watch();
    });
    void win
      .loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(glancePage(placement, this.env.platform))}`,
      )
      .then(
        () => {
          panel.ready = true;
          // The display may have changed while the page loaded.
          this.sizeBar(panel);
          this.paint(id);
        },
        () => {
          this.drop(panel);
          if (!win.isDestroyed()) win.destroy();
        },
      );
    return panel;
  }

  private paint(id: number): void {
    if (this.disposed) return;
    const hidden = this.hidden(id);
    const panel = hidden ? this.panels.get(id) : this.panel(id);
    if (!panel || panel.win.isDestroyed()) return;
    if (hidden) {
      this.drop(panel);
      if (panel.shown) panel.win.hide();
      panel.shown = false;
      this.watch();
      // A pointer that was on the shape when it went must not leave the window catching clicks.
      if (this.env.platform === "darwin") panel.win.setIgnoreMouseEvents(true, { forward: true });
      return;
    }
    if (!panel.ready) return;
    if (!panel.shown) {
      panel.win.showInactive();
      panel.shown = true;
      this.watch();
    }
    const view = glanceView(
      this.glance,
      panel.pops.current(),
      this.env.overlayUp(),
      this.env.rightToLeft(),
    );
    void panel.win.webContents
      .executeJavaScript(`window.glance(${JSON.stringify(view)})`)
      .catch(() => {
        this.drop(panel);
        if (!panel.win.isDestroyed()) panel.win.destroy();
      });
  }

  private heard(id: number, line: string): void {
    const panel = this.panels.get(id);
    const signal = readSignal(line);
    if (!panel || !signal || panel.win.isDestroyed()) return;
    const windows = this.env.platform === "win32";
    if (signal.kind === "enter" && !windows) panel.win.setIgnoreMouseEvents(false);
    else if (signal.kind === "leave" && !windows)
      panel.win.setIgnoreMouseEvents(true, { forward: true });
    else if (signal.kind === "shape" && windows) panel.win.setShape(signal.rects);
    else if (signal.kind === "pop-done") {
      // The page names the pop whose time ended: one that has already gone, or a successor, is not retired by it.
      const done = panel.pops.current()?.pop;
      if (!done || String(done.seq) !== signal.id) return;
      panel.pops.finish();
      // A pop that goes without the page ever having drawn it still owes its notification.
      if (done && !done.seen) done.lost?.();
      this.paint(id);
    } else if (signal.kind === "pop-shown") {
      // The page drew this pop's words on screen: only now is the notification it replaced not owed.
      const current = panel.pops.current()?.pop;
      if (current && String(current.seq) === signal.id) current.seen = true;
    } else if (signal.kind === "pop") {
      // The pop on show, named by its own number: a row of the same card is another click.
      const current = panel.pops.current()?.pop;
      if (!current || String(current.seq) !== signal.id) return;
      panel.pops.finish();
      this.env.openCard(current.cardId, current.opening, true);
      this.paint(id);
    } else if (signal.kind === "card") {
      // A row belongs to the first mate the window shows and spends no pop, even one about the same card.
      this.env.openCard(signal.id, undefined, false);
    } else if (signal.kind === "task") this.env.openTask(signal.id);
  }
}
