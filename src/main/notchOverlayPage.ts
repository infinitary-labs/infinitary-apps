import { NOTCH_WIDTH, WING_WIDTH } from "./notchOverlayGeometry";

/**
 * The overlay's page: two black wings that slide out from either side of the
 * notch, decisions on the left and notes on the right, numbers only. A wing
 * whose count is zero dims; nothing at all shows when both are zero. A count
 * that changes bumps once, and a reduced-motion setting turns every move into
 * a cut. The page speaks no words, so it needs no catalog.
 */
export function notchOverlayPage(): string {
  return `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden;cursor:default;user-select:none;-webkit-user-select:none}
#row{display:flex;height:100%;justify-content:center}
.wing{width:${WING_WIDTH}px;background:#000;color:#fff;font:600 15px/1 -apple-system,system-ui,sans-serif;font-variant-numeric:tabular-nums;display:flex;align-items:center;justify-content:center;gap:5px;opacity:0;transition:transform 320ms cubic-bezier(.2,.9,.25,1.15),opacity 200ms ease}
#d{border-bottom-left-radius:14px;transform:translateX(${WING_WIDTH}px)}
#n{border-bottom-right-radius:14px;transform:translateX(-${WING_WIDTH}px)}
#gap{width:${NOTCH_WIDTH}px}
.on{opacity:1;transform:none!important}
.zero{opacity:.45}
#d i{color:#ffb347;font-style:normal}
#n i{color:#9ab;font-style:normal}
.bump b{animation:bump 360ms ease}
@keyframes bump{40%{transform:scale(1.35)}}
@media (prefers-reduced-motion:reduce){.wing{transition:none}.bump b{animation:none}}
</style><div id="row"><div class="wing" id="d"><i>◆</i><b>0</b></div><div id="gap"></div><div class="wing" id="n"><i>✎</i><b>0</b></div></div>
<script>
const wings={d:document.getElementById("d"),n:document.getElementById("n")};
const last={d:0,n:0};
function set(key,count){
  const wing=wings[key],b=wing.querySelector("b");
  b.textContent=String(count);
  if(count!==last[key]&&count>0){wing.classList.remove("bump");void wing.offsetWidth;wing.classList.add("bump")}
  last[key]=count;
  wing.classList.toggle("zero",count===0);
}
window.setCounts=function(decisions,notes){
  set("d",decisions);set("n",notes);
  const any=decisions+notes>0;
  wings.d.classList.toggle("on",any);wings.n.classList.toggle("on",any);
};
document.addEventListener("click",()=>{document.title="open:"+Date.now()});
</script>`;
}
