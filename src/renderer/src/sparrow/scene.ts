import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import sparrowModelUrl from "./assets/house-sparrow.glb?url";
import { CLIP_NAMES, type Clip, type Orientation } from "./geometry";

export type SceneStatus = "loading" | "ready" | "unavailable";

export type SparrowPose = Orientation & {
  /** Root (feet) position in window pixels. */
  x: number;
  y: number;
  /** Pixels per model metre. */
  scale: number;
  clip: Clip;
};

const CLIPS: readonly Clip[] = [CLIP_NAMES.perch, CLIP_NAMES.flap, CLIP_NAMES.glide];
const CLIP_FADE_SECONDS = 0.14;

/**
 * The WebGL side of the sparrow: three.js, the bundled House Sparrow GLB
 * and its three clips, lit and drawn on a transparent canvas over the window.
 * It draws in window pixels through an orthographic camera, so the flight
 * geometry and the DOM's rectangles share one coordinate system.
 */
export class SparrowScene {
  private readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.OrthographicCamera | null = null;
  private bird: THREE.Group | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private readonly actions = new Map<Clip, THREE.AnimationAction>();
  private active: { clip: Clip; action: THREE.AnimationAction } | null = null;
  private viewport = { width: 0, height: 0 };
  private disposed = false;
  status: SceneStatus = "loading";

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  async load(): Promise<boolean> {
    if (this.disposed) return false;
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        alpha: true,
        antialias: true,
        powerPreference: "low-power",
      });
    } catch {
      this.status = "unavailable";
      return false;
    }
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(0, 1, 1, 0, 1, 2000);
    this.camera.position.set(0, 0, 1000);
    this.camera.lookAt(0, 0, 0);

    const hemisphere = new THREE.HemisphereLight(0xbfd4ff, 0x33291f, 2.2);
    this.scene.add(hemisphere);
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(2, 4, 3);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x99bbff, 0.9);
    fill.position.set(-2, 1, -2);
    this.scene.add(fill);

    // The model carries its textures as data URIs, and the renderer's CSP
    // allows data: images but no blob: ones. GLTFLoader would decode them
    // through ImageBitmapLoader (fetch, blocked by connect-src); a TextureLoader
    // handler loads them as plain images instead, keeping the color maps.
    const manager = new THREE.LoadingManager();
    manager.addHandler(/^data:image\//, new THREE.TextureLoader(manager));
    let gltf: Awaited<ReturnType<GLTFLoader["loadAsync"]>>;
    try {
      gltf = await new GLTFLoader(manager).loadAsync(sparrowModelUrl);
    } catch {
      if (!this.disposed) this.status = "unavailable";
      return false;
    }
    if (this.disposed || !this.scene || !this.camera) {
      this.disposeObject(gltf.scene);
      return false;
    }

    this.bird = new THREE.Group();
    this.bird.add(gltf.scene);
    this.scene.add(this.bird);
    this.mixer = new THREE.AnimationMixer(gltf.scene);

    for (const name of CLIPS) {
      const clip = THREE.AnimationClip.findByName(gltf.animations, name);
      if (!clip) {
        this.status = "unavailable";
        return false;
      }
      const action = this.mixer.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Number.POSITIVE_INFINITY);
      action.clampWhenFinished = false;
      this.actions.set(name, action);
    }
    this.setClip(CLIP_NAMES.perch, true);
    this.mixer.update(0);
    this.renderer.compile(this.scene, this.camera);
    this.status = "ready";
    return true;
  }

  private setClip(clip: Clip, instant: boolean): void {
    if (this.active?.clip === clip) return;
    const next = this.actions.get(clip);
    if (!next) return;
    next.reset();
    next.setEffectiveTimeScale(1);
    next.setEffectiveWeight(1);
    if (instant || !this.active) {
      this.active?.action.stop();
      next.play();
    } else {
      next.fadeIn(CLIP_FADE_SECONDS).play();
      this.active.action.fadeOut(CLIP_FADE_SECONDS);
    }
    this.active = { clip, action: next };
  }

  resize(width: number, height: number): void {
    if (!this.renderer || !this.camera) return;
    const w = Math.round(width);
    const h = Math.round(height);
    if (w < 1 || h < 1) return;
    if (this.viewport.width !== w || this.viewport.height !== h) {
      this.viewport = { width: w, height: h };
      this.camera.left = 0;
      this.camera.right = w;
      this.camera.top = h;
      this.camera.bottom = 0;
      this.camera.updateProjectionMatrix();
    }
    const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(pixelRatio);
    const backingWidth = Math.round(w * pixelRatio);
    const backingHeight = Math.round(h * pixelRatio);
    // releaseCanvas() zeroes the backing store while the window is hidden;
    // setSize restores it on the first shown frame as well as on a resize.
    if (this.canvas.width !== backingWidth || this.canvas.height !== backingHeight) {
      this.renderer.setSize(w, h, false);
    }
  }

  applyPose(pose: SparrowPose): void {
    if (!this.bird) return;
    this.bird.position.set(pose.x, this.viewport.height - pose.y, 0);
    this.bird.rotation.order = "YXZ";
    this.bird.rotation.set(pose.pitch, pose.yaw, pose.roll);
    this.bird.scale.setScalar(pose.scale);
    this.setClip(pose.clip, false);
  }

  /** Draw the current pose; `dt` advances bone and wing-morph animation. */
  draw(dt: number): boolean {
    if (!this.renderer || !this.scene || !this.camera || !this.mixer) return false;
    this.mixer.update(dt > 0 ? dt : 0);
    this.renderer.render(this.scene, this.camera);
    return true;
  }

  /** Give the drawing buffer back while the window is hidden. */
  release(): void {
    if (this.canvas.width !== 0) this.canvas.width = 0;
    if (this.canvas.height !== 0) this.canvas.height = 0;
  }

  private disposeObject(root: THREE.Object3D): void {
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        const maps = material as THREE.MeshStandardMaterial;
        for (const texture of [
          maps.map,
          maps.normalMap,
          maps.roughnessMap,
          maps.metalnessMap,
          maps.aoMap,
          maps.emissiveMap,
        ]) {
          texture?.dispose();
        }
        material.dispose();
      }
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mixer?.stopAllAction();
    if (this.bird) this.disposeObject(this.bird);
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.bird = null;
    this.mixer = null;
    this.actions.clear();
    this.active = null;
    this.status = "unavailable";
  }
}
