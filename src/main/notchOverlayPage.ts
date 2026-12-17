import { frameFontUrl } from "../shared/plugins/frameDocument";
import {
  DETAIL_HEIGHT,
  MONITOR_WIDTH,
  NOTCH_WIDTH,
  type OverlayPlacement,
} from "./notchOverlayGeometry";

/** Empty strings retract the corresponding wing. No card content goes into the document. */
export type NotchReadout = {
  decisions: string;
  notes: string;
  attention: string;
  label: string;
  value: string;
  direction: "ltr" | "rtl";
};

/** Only the visible counts take pointer events, even when the window spans the hover line. */
export function notchOverlayPage(
  layout: OverlayPlacement["layout"],
  cameraGap = NOTCH_WIDTH,
): string {
  return `<!doctype html><html class="${layout}"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src app-frame:">
<style>
@font-face{font-family:Numbers;src:url('${frameFontUrl("jetbrainsmono-normal-latin.woff2")}');font-weight:100 800}
@font-face{font-family:Label;src:url('${frameFontUrl("spacegrotesk-latin.woff2")}');font-weight:300 700}
:root{--side:calc((100vw - ${cameraGap}px) / 2);--line:${DETAIL_HEIGHT}px;--fold:360ms cubic-bezier(.32,.72,0,1);--ink:#000;--accent:#7fdcff;--hot:#ffa257}
html,body{margin:0;height:100%;overflow:hidden;user-select:none;-webkit-user-select:none}
#row{position:relative;height:calc(100% - var(--line))}
button{appearance:none;padding:0;border:0;background:var(--ink);position:absolute;top:0;height:100%;width:calc(var(--side) - 8px);
  display:flex;align-items:center;justify-content:center;gap:5px;cursor:pointer;color:#f4faff;pointer-events:none;
  transition:transform var(--fold),opacity 160ms ease;opacity:0}
button:focus-visible{outline:2px solid var(--accent);outline-offset:-3px}
button::before,button::after{content:'';position:absolute;background:var(--ink);pointer-events:none}
button::before{width:16px;height:100%;top:0}
button::after{width:8px;height:8px;top:0;background:radial-gradient(circle at 0 100%,transparent 7.4px,var(--ink) 8px)}
#d{left:8px;border-bottom-left-radius:18px;transform:translateX(100%)}
#n{right:8px;border-bottom-right-radius:18px;transform:translateX(-100%);color:#dce3ec}
#d::before{left:100%}#d::after{right:100%}#n::before{right:100%}#n::after{left:100%;transform:scaleX(-1)}
#row .on{pointer-events:auto;opacity:1;transform:none}
#row .dotOnly{width:30px;left:calc(var(--side) - 30px)}
#row .dotOnly svg,#row .dotOnly b{display:none}
#dot{width:5px;height:5px;border-radius:50%;background:var(--hot);flex:none}
#dot[hidden]{display:none}
svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round}
#d svg{color:var(--accent)}#n svg{color:#b8c4d2}
b{font:550 16px/1 Numbers,ui-monospace,monospace;font-variant-numeric:tabular-nums}
button.wide{gap:3px}button.wide b{font-size:13px}button.wide svg{width:14px}
button.large svg{display:none}button.large b{font-size:12px}
#detail{position:absolute;bottom:0;left:var(--side);right:var(--side);padding:20px 9px 3px;height:calc(var(--line) - 3px);
  background:var(--ink);border-radius:0 0 18px 18px;pointer-events:none;display:flex;align-items:center;justify-content:center;
  transform:translateY(calc(-1 * var(--line)));visibility:hidden;opacity:0;transition:transform var(--fold),opacity 160ms ease,visibility 160ms}
#detail.left{left:8px}#detail.right{right:8px}#detail.small{left:calc(var(--side) - 30px)}
#detail.show:has(#value:not(:empty)){transform:none;visibility:visible;opacity:1}
#fact{display:flex;align-items:center;gap:9px;white-space:nowrap;color:#e3e8f0;font:500 13px/1 Label,system-ui,sans-serif}
#fact svg{color:#a8b3c5;width:15px;height:15px}#value{font:500 13px/1 Numbers,ui-monospace,monospace;color:#fafcff}
#fact.alert svg{display:none}#fact.alert #value{color:var(--hot)}
.monitor #row{display:flex;width:max-content;margin:auto;overflow:hidden;border-radius:20px;background:var(--ink);pointer-events:none}
.monitor #row button{position:relative;left:auto;right:auto;width:0;overflow:hidden;border-radius:0;transition:width var(--fold),opacity 160ms ease;transform:none}
.monitor #row button.on{width:calc(100vw * 62 / ${MONITOR_WIDTH})}
.monitor #row button.dotOnly.on{width:34px}
.monitor #row button::before,.monitor #row button::after{display:none}
.monitor #row #d.on+#n.on::before{display:block;left:0;top:9px;height:14px;width:1px;background:#373b42}
.monitor #row button:focus-visible{border-radius:18px}
.monitor #row button b{flex:none}
.monitor #detail{left:0;right:0;bottom:auto;top:0;border-radius:20px;padding:32px 10px 4px;box-sizing:border-box;height:100%;transform-origin:50% 0;transform:scale(.45,.48)}
.monitor #detail.show{transform:none}
@media(prefers-reduced-motion:reduce){button,#detail,.monitor #row button,.monitor #detail{transition:none}}
</style>
<div id="detail"><div id="fact"><svg viewBox="-8 -8 16 16"><circle r="6.5"/><path d="M0 -3V0L2.4 1.5"/></svg><span id="label"></span><span id="value"></span></div></div>
<div id="row">
<button id="d"><span id="dot" hidden></span><svg viewBox="-10 -10 20 20"><path d="M0 7V4C0 -1 -6 0 -6 -5V-7M-9 -4L-6 -7 -3 -4M0 4C0 -1 6 0 6 -5V-7M3 -4L6 -7 9 -4"/></svg><b></b></button>
<button id="n"><b></b><svg viewBox="-9 -9 18 18"><path d="M-4.6 -7H4.6Q6.4 -7 6.4 -5.2V2.4L1.8 7H-4.6Q-6.4 7 -6.4 5.2V-5.2Q-6.4 -7 -4.6 -7ZM6.4 2.4H3.5Q1.8 2.4 1.8 4.1V7M-3 -2.8H3M-3 .5H.2"/></svg></button>
</div>
<script>
const get=id=>document.getElementById(id);
const detail=get('detail'),fact=get('fact'),motion=matchMedia('(prefers-reduced-motion: reduce)');
let over=null, serial=0;
function tell(event){document.title=event+':'+(++serial)}
function hover(wing){
  if(wing===over)return;
  over=wing;
  detail.classList.toggle('show',!!wing);
  tell(wing?'enter':'leave');
}
for(const wing of [get('d'),get('n')]){
  wing.addEventListener('mouseenter',()=>hover(wing));
  wing.addEventListener('mouseleave',()=>hover(null));
  wing.addEventListener('focus',()=>hover(wing));
  wing.addEventListener('blur',()=>hover(null));
  wing.addEventListener('click',()=>tell('open'));
}
function update(wing,count,attention){
  const digit=wing.querySelector('b'),visible=!!(count||attention);
  if(!visible && over===wing)hover(null);
  wing.disabled=!visible;
  wing.classList.toggle('on',visible);
  if(!visible)return;
  wing.classList.toggle('dotOnly',!count);
  wing.classList.toggle('wide',count.length>2 || (attention && count.length===2));
  wing.classList.toggle('large',count.length>3);
  if(count===digit.textContent)return;
  const sign=Number(count)<Number(digit.textContent)?-1:1;
  const bump=digit.textContent && count && !motion.matches;
  digit.textContent=count;
  digit.getAnimations().forEach(a=>a.cancel());
  if(bump)digit.animate([{transform:'translateY('+sign*5+'px)',opacity:0},{transform:'none',opacity:1}],{duration:200,easing:'cubic-bezier(.32,.72,0,1)'});
}
function fit(){
  const available=detail.clientWidth-18;
  fact.style.transform='scale('+Math.min(1,available/Math.max(1,fact.scrollWidth))+')';
}
document.fonts.addEventListener('loadingdone',fit);
window.setCounts=({decisions,notes,attention,label,value,direction})=>{
  update(get('d'),decisions,attention);update(get('n'),notes,'');
  if(!decisions&&!notes&&!attention){
    return Promise.allSettled(document.getAnimations().map(a=>a.finished)).then(()=>undefined);
  }
  get('dot').hidden=!attention;
  detail.classList.toggle('left',!!decisions);
  detail.classList.toggle('small',!decisions&&!!attention);
  detail.classList.toggle('right',!!notes);
  fact.classList.toggle('alert',!!attention);
  fact.dir=direction;
  get('label').textContent=label;get('value').textContent=value;
  fit();
};
</script>`;
}
