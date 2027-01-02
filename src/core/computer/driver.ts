/**
 * macOS computer driver for `infinitary-computer-axi`.
 *
 * Reads an app's accessibility tree with stable refs and delivers `set-value`
 * and `click` by ref, in the background, through osascript's JavaScript for
 * Automation against the Accessibility API. Every script is a JXA `run(argv)`
 * body: osascript hands plain strings in `argv`, so nothing is a wrapped
 * NSString, and no script calls `exit()`, which JXA does not define.
 *
 * `AppKit` is the framework that exports both `NSWorkspace` (the running apps)
 * and the AX functions; importing `ApplicationServices` leaves `$.NSWorkspace`
 * undefined, and the AX constants are not bridged, so the attribute names are
 * the plain strings the API takes.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const OSCRIPT = "/usr/bin/osascript";

/** Shared by every script: find the running app by its localized name. */
const FIND_APP = `
var ws=$.NSWorkspace.sharedWorkspace.runningApplications.js;var app=null;
for(var i=0;i<ws.length;i++){if(String(ws[i].localizedName.js)===appname){app=ws[i];break;}}`;

/** Shared by every script: read one AX attribute, "" when it is absent. */
const AX_HELPERS = `
function a(e,x){var v=Ref();var err=$.AXUIElementCopyAttributeValue(e,x,v);return err===0?v[0]:null;}
function s(e,x){var v=a(e,x);if(v===null)return"";if(typeof v==="string")return v;try{return String(v.jsValue());}catch(err){return String(v);}}`;

/** Shared: walk the tree depth-first, numbering controls in the same order everywhere. */
const WALK = `
function walk(e,d,m,visit){if(d>m)return;var r=s(e,"AXRole");if(r){if(visit(e,r)===false)return;}
  var kids=a(e,"AXChildren");if(kids)for(var i=0;i<kids.length;i++)walk(kids[i],d+1,m,visit);}`;

const LIST = `ObjC.import("AppKit");
function run(argv){
  var appname=argv[0]||"";${FIND_APP}
  if(!app)return JSON.stringify({ok:false,reason:"app not running",app:appname});
  var axe=$.AXUIElementCreateApplication(app.processIdentifier);${AX_HELPERS}
  var out=[];var c=0;
  ${WALK}
  walk(axe,0,12,function(e,r){c++;out.push({ref:"c"+c,role:r,title:s(e,"AXTitle"),label:s(e,"AXDescription"),value:s(e,"AXValue")});return true;});
  return JSON.stringify({ok:true,app:appname,controls:out});
}`;

/** The control a ref names, without acting on it. */
const ROLE = `ObjC.import("AppKit");
function run(argv){
  var appname=argv[0]||"";var ref=argv[1]||"";${FIND_APP}
  if(!app)return JSON.stringify({ok:false,reason:"app not running",app:appname});
  var axe=$.AXUIElementCreateApplication(app.processIdentifier);${AX_HELPERS}
  var want=parseInt(String(ref).replace(/^c/,""),10);var cnt=0;var role=null;
  ${WALK}
  walk(axe,0,12,function(e,r){cnt++;if(cnt===want){role=r;return false;}return true;});
  return JSON.stringify({ok:true,role:role});
}`;

const SET = `ObjC.import("AppKit");
function run(argv){
  var appname=argv[0]||"";var ref=argv[1]||"";var val=argv[2]||"";${FIND_APP}
  if(!app)return JSON.stringify({ok:false,reason:"app not running",app:appname});
  var axe=$.AXUIElementCreateApplication(app.processIdentifier);${AX_HELPERS}
  var want=parseInt(String(ref).replace(/^c/,""),10);var cnt=0;var target=null;var tr="";
  ${WALK}
  walk(axe,0,12,function(e,r){cnt++;if(cnt===want){target=e;tr=r;return false;}return true;});
  if(target===null)return JSON.stringify({ok:false,reason:"ref not found",ref:ref});
  var err=$.AXUIElementSetAttributeValue(target,"AXValue",val);
  var readback="";if(err===0){readback=s(target,"AXValue");}
  return JSON.stringify({ok:err===0,verified:err===0&&readback===val,reason:err===0?"":err,readback:readback,role:tr});
}`;

const CLICK = `ObjC.import("AppKit");
function run(argv){
  var appname=argv[0]||"";var ref=argv[1]||"";${FIND_APP}
  if(!app)return JSON.stringify({ok:false,reason:"app not running",app:appname});
  var axe=$.AXUIElementCreateApplication(app.processIdentifier);${AX_HELPERS}
  var want=parseInt(String(ref).replace(/^c/,""),10);var cnt=0;var target=null;var tr="";
  ${WALK}
  walk(axe,0,12,function(e,r){cnt++;if(cnt===want){target=e;tr=r;return false;}return true;});
  if(target===null)return JSON.stringify({ok:false,reason:"ref not found",ref:ref});
  // A control with no AXPress action is one the session cannot deliver in the
  // background: nothing is sent, and a card yes for foreground is what would
  // pass (docs/axi-commands.md, "The computer command").
  var names=Ref();
  if($.AXUIElementCopyActionNames(target,names)!==0||names[0]===null
     ||names[0].js.indexOf("AXPress")<0)
    return JSON.stringify({ok:false,background:false,role:tr,
      reason:"this control cannot be pressed in the background; a card yes for foreground is what passes"});
  var err=$.AXUIElementPerformAction(target,"AXPress");
  return JSON.stringify({ok:err===0,reason:err===0?"":String(err),role:tr});
}`;

export type TreeNode = { ref: string; role: string; title: string; label: string; value: string };

export interface ComputerDriver {
  list(app: string): Promise<{ ok: boolean; app?: string; controls?: TreeNode[]; reason?: string }>;
  setValue(
    app: string,
    ref: string,
    value: string,
  ): Promise<{ ok: boolean; verified?: boolean; reason?: string }>;
  click(app: string, ref: string): Promise<{ ok: boolean; reason?: string }>;
}

export class MacComputerDriver implements ComputerDriver {
  /**
   * The role each control was listed as, per app. A ref whose control now
   * holds another role is stale: it is refused by its parameter name before
   * anything is sent, and the crewmate reads a fresh list.
   */
  private readonly snapshots = new Map<string, Map<string, string>>();
  /**
   * Apps whose last action did not verify. The next action on one is refused
   * until a fresh list is read: an unverified action is never a success, and
   * acting again on an unknown state can compound it.
   */
  private readonly unverified = new Map<string, string>();

  private async run(script: string, args: string[]): Promise<Record<string, unknown>> {
    const { stdout } = await exec(OSCRIPT, ["-l", "JavaScript", "-e", script, ...args]);
    return JSON.parse(stdout) as Record<string, unknown>;
  }

  async list(app: string) {
    const parsed = await this.run(LIST, [app]);
    if (parsed.ok) this.unverified.delete(app);
    if (parsed.ok && Array.isArray(parsed.controls)) {
      const seen = new Map<string, string>();
      for (const c of parsed.controls as TreeNode[]) seen.set(c.ref, c.role);
      this.snapshots.set(app, seen);
    }
    return parsed as Awaited<ReturnType<ComputerDriver["list"]>>;
  }

  /** Whether a ref still names the control it was listed as; the reason it does not. */
  private async stale(app: string, ref: string): Promise<string | undefined> {
    const listed = this.snapshots.get(app)?.get(ref);
    // i18n-exempt: served to a crewmate in English
    if (!listed) return `ref ${ref} was never listed: read a fresh list of ${app} before acting.`;
    const now = await this.run(ROLE, [app, ref]);
    const role = typeof now.role === "string" ? now.role : undefined;
    // i18n-exempt: served to a crewmate in English
    if (!role)
      return `ref ${ref} is stale: ${app} has no such control now. Read a fresh list before acting.`;
    // i18n-exempt: served to a crewmate in English
    if (role !== listed)
      return `ref ${ref} is stale: it named a ${listed} control and now names a ${role}. Read a fresh list before acting.`;
    return undefined;
  }

  /** Whether this app waits on a fresh list because its last action did not verify. */
  private pending(app: string): string | undefined {
    const why = this.unverified.get(app);
    // i18n-exempt: served to a crewmate in English
    return why
      ? `the last action on ${app} was not verified (${why}); read a fresh list before acting.`
      : undefined;
  }

  async setValue(app: string, ref: string, value: string) {
    const pending = this.pending(app);
    if (pending) return { ok: false, verified: false, reason: pending };
    const stale = await this.stale(app, ref);
    if (stale) return { ok: false, verified: false, reason: stale };
    const r = (await this.run(SET, [app, ref, value])) as Awaited<
      ReturnType<ComputerDriver["setValue"]>
    >;
    // i18n-exempt: served to a crewmate in English
    if (!r.ok || !r.verified) this.unverified.set(app, r.reason ?? "the value did not read back");
    return r;
  }

  async click(app: string, ref: string) {
    const pending = this.pending(app);
    if (pending) return { ok: false, reason: pending };
    const stale = await this.stale(app, ref);
    if (stale) return { ok: false, reason: stale };
    const r = (await this.run(CLICK, [app, ref])) as Awaited<ReturnType<ComputerDriver["click"]>>;
    // i18n-exempt: served to a crewmate in English
    if (!r.ok) this.unverified.set(app, r.reason ?? "the action failed");
    return r;
  }
}
