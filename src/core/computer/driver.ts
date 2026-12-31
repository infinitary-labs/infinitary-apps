/**
 * macOS computer driver for infinitary-computer-axi.
 * Reads an app's accessibility tree with stable refs, and delivers set-value
 * and click actions by ref, always in the background, through osascript /
 * JavaScript for Automation against the Accessibility API.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const OSCRIPT = "/usr/bin/osascript";

const LIST = `ObjC.import("ApplicationServices");
var args=$.NSProcessInfo.processInfo.arguments.js;
var appname=""; for(var i=0;i<args.length;i++){if(String(args[i])==="--app"&&i+1<args.length)appname=String(args[i+1]);}
var ws=$.NSWorkspace.sharedWorkspace.runningApplications.js;var app=null;
for(var i=0;i<ws.length;i++){if(String(ws[i].localizedName.js)===appname){app=ws[i];break;}}
if(!app){JSON.stringify({ok:false,reason:"app not running",app:appname});exit(1);}
else{var axe=$.AXUIElementCreateApplication(app.processIdentifier);var out=[];var c=0;
function walk(e,d,m){if(d>m)return;var r=s(e,$.kAXRoleAttribute);if(r){c++;out.push({ref:"c"+c,role:r,title:t(e),label:l(e),value:v(e)});}
var kids=a(e,$.kAXChildrenAttribute);if(kids)for(var i=0;i<kids.length;i++)walk(kids[i],d+1,m);}
function a(e,x){var v=Ref();var err=$.AXUIElementCopyAttributeValue(e,x,v);return err===0?v[0]:null;}
function s(e,x){var v=a(e,x);if(v===null)return"";if(typeof v==="string")return v;try{return String(v.jsValue());}catch(err){return String(v);}}
function t(e){return s(e,$.kAXTitleAttribute);}
function l(e){return s(e,$.kAXDescriptionAttribute);}
function v(e){var v=a(e,$.kAXValueAttribute);if(v===null)return"";if(typeof v==="string")return v;try{return String(v.jsValue());}catch(err){return String(v);}}
walk(axe,0,12);JSON.stringify({ok:true,app:appname,controls:out});}`;

const SET = `ObjC.import("ApplicationServices");
var args=$.NSProcessInfo.processInfo.arguments.js;var ref="";var val="";var appname="";
for(var i=0;i<args.length;i++){if(String(args[i])==="--ref"&&i+1<args.length)ref=String(args[i+1]);if(String(args[i])==="--value"&&i+1<args.length)val=String(args[i+1]);if(String(args[i])==="--app"&&i+1<args.length)appname=String(args[i+1]);}
var ws=$.NSWorkspace.sharedWorkspace.runningApplications.js;var app=null;
for(var i=0;i<ws.length;i++){if(String(ws[i].localizedName.js)===appname){app=ws[i];break;}}
if(!app){JSON.stringify({ok:false,reason:"app not running",app:appname});exit(1);}
var axe=$.AXUIElementCreateApplication(app.processIdentifier);
var target=null;var want=parseInt(String(ref).replace(/^c/,""),10);var cnt=0;
function walk2(e,d,m){if(target!==null||d>m)return;var r=s(e,$.kAXRoleAttribute);if(r){cnt++;if(cnt===want){target=e;return;}}
var kids=a(e,$.kAXChildrenAttribute);if(kids)for(var i=0;i<kids.length;i++)walk2(kids[i],d+1,m);}
walk2(axe,0,12);
if(target===null){JSON.stringify({ok:false,reason:"ref not found",ref:ref});exit(1);}
var w=Ref();var err=$.AXUIElementSetAttributeValue(target,$.kAXValueAttribute,val);
var readback="";if(err===0){var vv=a(target,$.kAXValueAttribute);if(vv===null)readback="";else if(typeof vv==="string")readback=vv;else try{readback=String(vv.jsValue());}catch(e){readback=String(vv);}}
JSON.stringify({ok:err===0,verified:err===0&&readback===val,reason:err===0?"":err,readback:readback});`;

const CLICK = `ObjC.import("ApplicationServices");
var args=$.NSProcessInfo.processInfo.arguments.js;var ref="";
for(var i=0;i<args.length;i++){if(String(args[i])==="--ref"&&i+1<args.length)ref=String(args[i+1]);}
var ws=$.NSWorkspace.sharedWorkspace.runningApplications.js;var app=null;
for(var i=0;i<ws.length;i++){if(String(ws[i].localizedName.js)===args[args.indexOf("--app")+1]){app=ws[i];break;}}
if(!app){JSON.stringify({ok:false,reason:"app not running"});exit(1);}
var axe=$.AXUIElementCreateApplication(app.processIdentifier);var target=null;var want=parseInt(String(ref).replace(/^c/,""),10);var cnt=0;
function walk3(e,d,m){if(target!==null||d>m)return;var r=s(e,$.kAXRoleAttribute);if(r){cnt++;if(cnt===want){target=e;return;}}
var kids=a(e,$.kAXChildrenAttribute);if(kids)for(var i=0;i<kids.length;i++)walk3(kids[i],d+1,m);}
walk3(axe,0,12);
if(target===null){JSON.stringify({ok:false,reason:"ref not found",ref:ref});exit(1);}
var act=Ref();var err=$.AXUIElementPerformAction(target,$.kAXPressAction,act);
JSON.stringify({ok:err===0,reason:err===0?"":err});`;

export type TreeNode = { ref: string; role: string; title: string; label: string; value: string };

export interface ComputerDriver {
  list(app: string): Promise<{ ok: boolean; app?: string; controls?: TreeNode[]; reason?: string }>;
  setValue(
    app: string,
    ref: string,
    value: string,
  ): Promise<{ ok: boolean; verified: boolean; reason?: string }>;
  click(app: string, ref: string): Promise<{ ok: boolean; reason?: string }>;
}

export class MacComputerDriver implements ComputerDriver {
  async list(app: string) {
    const { stdout } = await exec(OSCRIPT, ["-l", "JavaScript", "-e", LIST, "--app", app]);
    return JSON.parse(stdout);
  }
  async setValue(app: string, ref: string, value: string) {
    const { stdout } = await exec(OSCRIPT, [
      "-l",
      "JavaScript",
      "-e",
      SET,
      "--app",
      app,
      "--ref",
      ref,
      "--value",
      value,
    ]);
    return JSON.parse(stdout);
  }
  async click(app: string, ref: string) {
    const { stdout } = await exec(OSCRIPT, [
      "-l",
      "JavaScript",
      "-e",
      CLICK,
      "--app",
      app,
      "--ref",
      ref,
    ]);
    return JSON.parse(stdout);
  }
}
