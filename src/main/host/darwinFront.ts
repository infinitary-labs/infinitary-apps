import { type ChildProcess, spawn } from "node:child_process";
import koffi from "koffi";
import { hostEnv } from "../../core/hostEnv";
import { hostPlatform } from "../../core/platform";
import type { MacFront } from "./chrome/chromeFront";

/**
 * The app in front on a Mac, read and put back through AppKit, which asks the
 * person for no permission (docs/task-browser.md, "The person's own browser
 * on a Mac"). The app reads it in its own process, and there puts itself
 * back. macOS refuses an app in the background that asks for any other app,
 * but not a program that is no app, so `osascript` asks for those. It waits
 * for each ask from the first watch to the last, since starting it takes
 * longer than the time between two keys.
 */

/** NSApplicationActivateIgnoringOtherApps: its main window only, never all of them. */
const IGNORING_OTHER_APPS = 2;

/** Electron's `systemPreferences`, as far as the watch needs it. */
type Workspace = {
  subscribeWorkspaceNotification: (event: string, heard: () => void) => number;
  unsubscribeWorkspaceNotification: (id: number) => void;
};

/** Undefined off macOS or where AppKit cannot load. */
export function darwinFront(workspace: Workspace): MacFront | undefined {
  if (hostPlatform() !== "darwin") return undefined;
  try {
    binding ??= bindAppKit();
  } catch {
    return undefined;
  }
  const { pid, activate } = binding;
  let helper: ChildProcess | undefined;
  const helping = (): ChildProcess => {
    if (helper) return helper;
    const started = spawn("/usr/bin/osascript", bringArguments(), {
      env: hostEnv(),
      stdio: ["pipe", "ignore", "ignore"],
    });
    helper = started;
    const gone = () => {
      if (helper === started) helper = undefined;
    };
    started.once("error", gone);
    started.once("exit", gone);
    // An ask that finds it gone is lost; the next one starts another.
    started.stdin?.on("error", gone);
    return started;
  };
  return {
    pid,
    bring: (app) => {
      if (!activate(app)) helping().stdin?.write(`${app}\n`);
    },
    onChange: (heard) => {
      helping();
      const id = workspace.subscribeWorkspaceNotification(
        "NSWorkspaceDidActivateApplicationNotification",
        heard,
      );
      return () => {
        workspace.unsubscribeWorkspaceNotification(id);
        helper?.stdin?.end();
        helper = undefined;
      };
    },
  };
}

/**
 * The arguments to macOS's `osascript` that bring each running app whose
 * process it reads, one a line, to the front, until its input ends, as it does
 * when the app is gone. A process that is no app brings nothing.
 */
export function bringArguments(): string[] {
  // i18n-exempt: a script osascript runs, which no window shows
  const script = `
    ObjC.import("AppKit");
    const asks = $.NSFileHandle.fileHandleWithStandardInput;
    for (let data = asks.availableData; data.length > 0; data = asks.availableData) {
      const text = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
      const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(text.trim().split("\\n").pop()));
      if (!app.isNil()) app.activateWithOptions(${IGNORING_OTHER_APPS});
    }`;
  return ["-l", "JavaScript", "-e", script];
}

type AppKit = {
  pid: () => number | undefined;
  /** Bring a running app to the front; false when macOS refuses or it is no app. */
  activate: (pid: number) => boolean;
};

/** One binding per process: koffi declares each signature once. */
let binding: AppKit | undefined;

function bindAppKit(): AppKit {
  const objc = koffi.load("/usr/lib/libobjc.A.dylib");
  koffi.load("/System/Library/Frameworks/AppKit.framework/AppKit");
  const getClass = objc.func("objc_getClass", "void *", ["str"]);
  const selector = objc.func("sel_registerName", "void *", ["str"]);
  const send = objc.func("objc_msgSend", "void *", ["void *", "void *"]);
  const sendPid = objc.func("objc_msgSend", "int", ["void *", "void *"]);
  const sendWithPid = objc.func("objc_msgSend", "void *", ["void *", "void *", "int"]);
  const sendOptions = objc.func("objc_msgSend", "uint8", ["void *", "void *", "ulong"]);
  const workspace = send(getClass("NSWorkspace"), selector("sharedWorkspace"));
  if (workspace == null) throw new Error("AppKit gave no workspace");
  return {
    pid: () => {
      const app = send(workspace, selector("frontmostApplication"));
      if (app == null) return undefined;
      const pid = sendPid(app, selector("processIdentifier"));
      return pid > 0 ? pid : undefined;
    },
    activate: (pid) => {
      const app = sendWithPid(
        getClass("NSRunningApplication"),
        selector("runningApplicationWithProcessIdentifier:"),
        pid,
      );
      return (
        app != null && sendOptions(app, selector("activateWithOptions:"), IGNORING_OTHER_APPS) === 1
      );
    },
  };
}
