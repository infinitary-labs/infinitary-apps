# The in-window sparrow

One decorative sparrow lives in a transparent layer over the window.
It is drawn in 3D with three.js on a WebGL canvas from a rigged CC0 house sparrow model, with flapping, gliding and perching clips.
It flies across the window between perches and sits on the window's own chrome: panel headers, the top bar and the message box's rim.
The layer takes no pointer input and no focus, stops when the window cannot be seen, paints one still frame under reduced motion and follows the window's inert state.
Its source lives in `src/renderer/src/sparrow/`; the bundled model and its credits are described below.

## Layers and input

The layer is a sibling after the top bar in `src/renderer/src/app/App.tsx`, laid over the whole window inside the app root at `z-index: 15`.
It sits above the rails, cards and top bar and below dialogs and drag surfaces, with `pointer-events: none` and `aria-hidden="true"`.
It adds no focusable node, key binding or pointer handler; the browser's hit testing passes straight through it.
When the app root becomes `inert`, the layer inherits that state because it is inside that root.

## Perches and flight

Every drawn frame reads the window's live layout instead of caching positions, so a moved, folded or removed panel changes the perch at once.
The perch points are read from `[data-rail] > [data-side-panel]` header boxes, `[data-topbar]`, and `[data-prompt-dock]`.
Panel headers offer a point per panel, off-centre by a stable hash of the panel id; the top bar offers its widest gap between controls; the message box offers a point near its left edge.
A flight lifts off, crosses to the far side of the window and comes down on the next perch.
It visits the perches in turn, wrapping around the list, so every panel, the message box and the top bar take a turn.
The simulation lives in `geometry.ts`; the scene in `scene.ts` draws the bundled GLB with three.js and its `GLTFLoader`.

## Lifecycle

The loop is driven by `useAnimationLoop` and pauses with `figuresSeen`, so it stops while the window is hidden or nobody is present.
When the page is hidden, the canvas releases its drawing buffer as the crew's canvases do, and it allocates again when the page shows.
Under `prefers-reduced-motion`, the loop paints one still frame on a perch and repaints only when the window's chrome moves.
The WebGL context and scene resources are released when the layer unmounts; a window without WebGL shows nothing and leaves the rest of the app unchanged.

## The model and its terms

The model is Mint's House Sparrow (animated), released under CC0 1.0 (`https://mint.gg/free-3d-models/house-sparrow`, `https://mint.gg/api/moving-packs/free/house-sparrow`).
Its original file has 17 joints and ten ground animations but no wing joints and no flight.
The bundled file in `src/renderer/src/sparrow/assets/house-sparrow.glb` adds three wing morph targets (`WingSpread`, `WingUp`, `WingDown`) and weight-only clips `Flap`, `Glide` and `Perch`.
It also makes the material double-sided.
No runtime network request fetches the model or three.js; both are in the renderer's local bundle.
Its three JPEG textures are data URIs inside the GLB,
so the renderer's CSP allows them as images without a `blob:` source or an extra network origin. three.js is MIT licensed;
its license and the model's notice ship under `licenses/sparrow/` in a packaged app,
and `NOTICE` names both.
