import { join } from "node:path";
import { JoinedHome } from "@core/devices/joinedHome";
import type { FolderMove } from "@core/folderMove/due";
import { readInstalled } from "@core/helper/background";
import { grantFollowed } from "@core/helper/fromWindow";
import { MAC_HOME_COPY_SYSTEM } from "@core/helper/homeCopy";
import { arrivingHere } from "@core/homeMove/arrivingState";
import { dataFolderRefusal } from "@core/storage/dataFolderRefusal";
import type { findWindowsGit } from "@core/windowsGit";
import { settingFrom } from "@shared/envSettings";
import { app } from "electron";
import { hostPlatform } from "../core/platform";
import { runningFile } from "../core/runningFile";
import { betweenStops, entryWaitMs, startedHere } from "./besideRun";
import { commandStarter } from "./commandStarter";
import { runsFromKeptCopy } from "./keptCopyRun";
import { commandHolding, keepsStarterBesideGrant, lockHolder } from "./runCommand";
import { readRunStatus } from "./runStatus";
import { ownStartEntry } from "./startAtBootContext";
import type { chooseUserDataDir } from "./userDataDir";
import type { WorkContext } from "./workContext";

/**
 * Whether this window starts the command that runs the first mate, and
 * whether it opens beside a run (docs/run.md, "The window starts it").
 */
export async function windowStartsRun(options: {
  windowless: boolean;
  dataDir: string;
  privacy: Parameters<typeof dataFolderRefusal>[1];
  move: FolderMove | null;
  userDataChoice: ReturnType<typeof chooseUserDataDir>;
  isolatedUserDataDir: string | undefined;
  work: WorkContext;
  restartWaitMs: number | undefined;
  startsHere: boolean;
  findGit: typeof findWindowsGit;
}) {
  const { windowless, dataDir, privacy, move, userDataChoice } = options;
  const { isolatedUserDataDir, work, restartWaitMs, startsHere, findGit } = options;
  // The window starts the command itself (docs/run.md, "The window starts
  // it"; the captain's answer on INF-1352's plan, starter=login-agent): with
  // none running, it sets `<app> run` up with this account's service manager
  // and opens beside it. Never where that run would not open the folder or
  // would control another computer, beside an earlier version's system job
  // (`mac-daemon`), which starts the run itself, or once the person chose
  // Start it here. A Mac's login agent `start-at-boot` writes is the window's
  // own, so the window starts the run with it as it does on Linux.
  const joinedHere = new JoinedHome(join(dataDir, "joined"));
  // A grant an address add left in the work folder takes the window's
  // starter away while no command runs, so the window opens as that home's
  // view as it always has; beside the command this app's own agent started it
  // keeps that agent, so the window opens beside the command and follows
  // along. A grant the window kept its own first mate beside counts as none.
  // A command the person started by hand keeps running, with no starter
  // beside it (docs/view.md, "Following along").
  const starterOptions = {
    work,
    flavor: work.place.flavor,
    dataDir,
    isolated: Boolean(isolatedUserDataDir),
    switched: userDataChoice.kind === "switch",
    packaged: app.isPackaged,
  };
  // Start it here over a run that its own agent started again since (the job's own start after a
  // force stop, or one that came in its place): the window opens beside that run as its own, with its
  // starter, and neither starts nor stops it; over a run started by hand, or none, it has no starter.
  // One reading decides both whether a command holds the folder and whether it is the agent's own,
  // so the window never opens beside an owned run with no starter, nor keeps a starter for none.
  // The same reading decides whether a grant waiting keeps the starter (`keepsStarterBesideGrant`).
  const holding = commandHolding(dataDir);
  // A command holds the folder that is not known to be the noted run, as where its birth cannot
  // be read: it may be a window's lock beside a stale note. The window keeps its starter, opens
  // beside nothing yet and asks whoever holds the lock to answer (`lockHolderKind`), starting again
  // once a run is known to hold it.
  const unknownHolder = holding.running && !holding.known;
  // A command started, or waited for, while a move is placed here or taken back would only be
  // refused as this window is (`ArrivingHeldError`): the window says so itself.
  const arriving = !windowless && (await arrivingHere(dataDir)) !== null;
  const starter =
    windowless ||
    move ||
    arriving ||
    (startsHere && holding.owned === null && !unknownHolder) ||
    ownStartEntry(dataDir) === "mac-daemon" ||
    dataFolderRefusal(dataDir, privacy) ||
    joinedHere.read() ||
    !keepsStarterBesideGrant(holding, grantFollowed(work.place.dataDir, joinedHere))
      ? null
      : commandStarter(starterOptions);
  let besideRun = !windowless && holding.running && holding.known;
  // A first mate a move before its copy went into Applications left on the work's kept copy, which
  // cannot update itself (#1605): this window's copy in Applications offers to restart it from here.
  // A development run may stand that first mate in (`INFINITARY_KEPT_COPY_STAND_IN`); an installed app never does.
  const owned = holding.owned;
  const keptCopyStandIn = !app.isPackaged && settingFrom(process.env, "KEPT_COPY_STAND_IN") === "1";
  const keptCopy =
    besideRun && starter && owned
      ? keptCopyStandIn ||
        (hostPlatform() === "darwin" &&
          app.isPackaged &&
          (await runsFromKeptCopy({
            kept: readInstalled(work.place.dataDir).app,
            runFile: () => runningFile(owned.pid),
            ownProgram: process.execPath,
            inApplications: app.isInApplicationsFolder(),
            keptVersion: MAC_HOME_COPY_SYSTEM.version,
            ownVersion: app.getVersion(),
          }).catch(() => false)))
      : false;
  // When this window started the command it opens beside, until that one welcomes it.
  let startedAt: number | undefined;
  // A window already running its first mate here holds the folder's lock:
  // this launch only focuses it, and a command started now could not open it.
  // Where the lock names no holder (Windows' own lock), a held one is a window's too.
  const holder = lockHolder(dataDir);
  const heldByWindow = holder === undefined ? hostPlatform() === "win32" : holder !== null;
  // An installed app on a Windows PC with no Git yet offers it first
  // (./windowsGitSetup.ts), which a run cannot: this window runs its own
  // first mate, and the next window starts the command once Git is there.
  const gitForRun =
    hostPlatform() !== "win32" ||
    !app.isPackaged ||
    !starter ||
    besideRun ||
    Boolean(await findGit(process.env));
  // The start asked of the service manager: the window opens beside the command without waiting for
  // its answer, and follows it (`BesideOptions.starting`).
  let commandStart: Promise<boolean> | undefined;
  // Start it here never starts the command: its starter only keeps the run it opens beside.
  if (!besideRun && starter && !startsHere && !heldByWindow && gitForRun) {
    // Where the service manager cannot be asked at all, as a Linux computer with no user systemd,
    // this window runs its own first mate rather than open beside a start that fails every launch.
    if ((await starter.startable?.()) ?? true) {
      startedAt = Date.now();
      besideRun = true;
      commandStart = starter.start();
    }
  } else if (!besideRun && !windowless && !startsHere && !arriving)
    besideRun = betweenStops(readRunStatus(dataDir), ownStartEntry(dataDir), {
      now: Date.now(),
      waitMs: entryWaitMs(restartWaitMs),
      startedHere: startedHere(dataDir),
    });
  return { starterOptions, starter, besideRun, keptCopy, startedAt, commandStart };
}
