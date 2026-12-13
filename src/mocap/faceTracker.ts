import { FaceLandmarker, FilesetResolver, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { MocapSettings, MocapTelemetry, RigParams } from '../types/rig';

const LOCAL_WASM_PATH = '/mediapipe/wasm';
const LOCAL_MODEL_PATH = '/mediapipe/face_landmarker.task';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Adaptive One-Euro Filter:
 * Eliminates high-frequency webcam landmark jitter when still, while dynamically
 * raising cutoff frequency during rapid blinks, jaw drops, or head turns for zero lag.
 */
class OneEuroFilter {
  private xPrev: number | null = null;
  private dxPrev = 0;
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;

  constructor(minCutoff = 1.6, beta = 0.06, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  public setParams(minCutoff: number, beta: number): void {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }

  public reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(0.001, dt));
  }

  public filter(x: number, dt: number): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      return x;
    }
    const dx = (x - this.xPrev) / Math.max(0.001, dt);
    const aD = this.alpha(this.dCutoff, dt);
    const edx = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const a = this.alpha(cutoff, dt);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = edx;
    return xHat;
  }
}

/**
 * Extract distortion-free 3D Head Pose (degrees) directly from MediaPipe's column-major 4x4
 * `facialTransformationMatrixes` (OpenGL right-handed camera space: +X = raw-image right, +Y = up, +Z = toward viewer).
 *
 * Column 0 = [m[0], m[1], m[2]]  (face +X right axis)
 * Column 1 = [m[4], m[5], m[6]]  (face +Y up axis)
 * Column 2 = [m[8], m[9], m[10]] (face +Z forward / nose axis)
 *
 * Returned sign conventions (in RAW unmirrored camera frame):
 * - yaw   > 0 : nose points toward raw-image RIGHT (= user's physical LEFT = mirror-LEFT)
 * - pitch > 0 : nose points UP toward ceiling
 * - roll  > 0 : head tilts CW in raw image (= user tilts toward physical LEFT shoulder = mirror-LEFT / CCW)
 */
function matrix4ToEulerDeg(m: Float32Array | number[]): { yaw: number; pitch: number; roll: number } {
  const r00 = m[0];
  const r10 = m[1];
  const r02 = m[8];
  const r12 = m[9];
  const r22 = m[10];

  const rad2deg = 180 / Math.PI;
  const yaw = Math.atan2(r02, r22) * rad2deg;
  const pitch = Math.atan2(r12, Math.hypot(r02, r22)) * rad2deg;
  const roll = Math.atan2(-r10, r00) * rad2deg;

  return { yaw, pitch, roll };
}

// Key facial contour indices for sleek Privacy Point-Cloud overlay
const FACE_OVAL_INDICES = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152,
  148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109, 10,
];
const LEFT_EYE_INDICES = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7, 33];
const RIGHT_EYE_INDICES = [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382, 362];
const LIPS_OUTER_INDICES = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146, 61];

export class MediaPipeFaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private lastVideoTime = -1;
  private lastStepMs = performance.now();
  private frameCounter = 0;
  private fpsTimestamp = performance.now();
  private currentFps = 0;

  private calibration = { yaw: 0, pitch: 0, roll: 0, jawOpen: 0, noseY: 0.5, hasNoseCal: false };
  private lastRaw = { yaw: 0, pitch: 0, roll: 0, jawOpen: 0, noseY: 0.5 };
  private filters = new Map<string, OneEuroFilter>();
  private smoothed: Partial<RigParams> = {};
  private latestLandmarks: NormalizedLandmark[] = [];

  public async start(videoEl: HTMLVideoElement): Promise<void> {
    this.stop();
    this.video = videoEl;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('当前浏览器不支持摄像头访问（需要 localhost 或 HTTPS 环境）');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: 'user',
        frameRate: { ideal: 30 },
      },
      audio: false,
    });
    videoEl.srcObject = this.stream;
    await videoEl.play();

    if (!this.landmarker) {
      const vision = await FilesetResolver.forVisionTasks(LOCAL_WASM_PATH);
      try {
        this.landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: LOCAL_MODEL_PATH,
            delegate: 'GPU',
          },
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
          runningMode: 'VIDEO',
          numFaces: 1,
        });
      } catch {
        // Automatic CPU fallback for headless / low-VRAM systems
        this.landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: LOCAL_MODEL_PATH,
            delegate: 'CPU',
          },
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
          runningMode: 'VIDEO',
          numFaces: 1,
        });
      }
    }

    this.running = true;
    this.lastVideoTime = -1;
    this.lastStepMs = performance.now();
    this.fpsTimestamp = performance.now();
    this.frameCounter = 0;
    this.calibration.hasNoseCal = false;
    this.filters.clear();
  }

  public stop(): void {
    this.running = false;
    this.latestLandmarks = [];
    this.filters.clear();
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
  }

  public calibrateNeutral(): void {
    this.calibration = { ...this.lastRaw, hasNoseCal: true };
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getLandmarks(): NormalizedLandmark[] {
    return this.latestLandmarks;
  }

  public step(settings: MocapSettings): { params: Partial<RigParams> | null; telemetry: MocapTelemetry } {
    if (
      !this.running ||
      !this.video ||
      !this.landmarker ||
      this.video.readyState < 2 ||
      this.video.videoWidth === 0 ||
      this.video.videoHeight === 0
    ) {
      return {
        params: null,
        telemetry: {
          active: this.running,
          loading: false,
          fps: this.currentFps,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
          audioLevel: 0,
        },
      };
    }

    const now = performance.now();
    if (this.video.currentTime === this.lastVideoTime) {
      const hasSmoothed = Object.keys(this.smoothed).length > 0;
      return {
        params: hasSmoothed ? this.smoothed : null,
        telemetry: {
          active: true,
          loading: false,
          fps: this.currentFps,
          faceDetected: this.latestLandmarks.length > 0,
          confidence: this.latestLandmarks.length > 0 ? 0.96 : 0,
          headYaw: this.smoothed.angleX ?? 0,
          headPitch: this.smoothed.angleY ?? 0,
          headRoll: this.smoothed.angleZ ?? 0,
          jawOpen: this.smoothed.mouthOpenY ?? 0,
          eyeBlinkL: 1 - (this.smoothed.eyeLOpen ?? 1),
          eyeBlinkR: 1 - (this.smoothed.eyeROpen ?? 1),
          audioLevel: 0,
        },
      };
    }

    const dt = clamp((now - this.lastStepMs) / 1000, 0.004, 0.1);
    this.lastStepMs = now;
    this.lastVideoTime = this.video.currentTime;
    this.frameCounter++;
    if (now - this.fpsTimestamp >= 1000) {
      this.currentFps = Math.round((this.frameCounter * 1000) / (now - this.fpsTimestamp));
      this.frameCounter = 0;
      this.fpsTimestamp = now;
    }

    let result;
    try {
      result = this.landmarker.detectForVideo(this.video, now);
    } catch {
      return {
        params: Object.keys(this.smoothed).length > 0 ? this.smoothed : null,
        telemetry: {
          active: true,
          loading: false,
          fps: this.currentFps,
          faceDetected: this.latestLandmarks.length > 0,
          confidence: 0,
          headYaw: this.smoothed.angleX ?? 0,
          headPitch: this.smoothed.angleY ?? 0,
          headRoll: this.smoothed.angleZ ?? 0,
          jawOpen: this.smoothed.mouthOpenY ?? 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
          audioLevel: 0,
        },
      };
    }
    if (!result.faceLandmarks || result.faceLandmarks.length === 0) {
      this.latestLandmarks = [];
      return {
        params: null,
        telemetry: {
          active: true,
          loading: false,
          fps: this.currentFps,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
          audioLevel: 0,
        },
      };
    }

    this.latestLandmarks = result.faceLandmarks[0];
    const bs: Record<string, number> = {};
    if (result.faceBlendshapes && result.faceBlendshapes[0]) {
      for (const cat of result.faceBlendshapes[0].categories) {
        bs[cat.categoryName] = cat.score;
      }
    }

    let rawYaw = 0;
    let rawPitch = 0;
    let rawRoll = 0;
    if (result.facialTransformationMatrixes && result.facialTransformationMatrixes[0]) {
      const e = matrix4ToEulerDeg(result.facialTransformationMatrixes[0].data);
      rawYaw = e.yaw;
      rawPitch = e.pitch;
      rawRoll = e.roll;
    }

    const rawJaw = bs.jawOpen ?? 0;
    const rawNoseY = this.latestLandmarks[1]?.y ?? 0.5;
    if (!this.calibration.hasNoseCal) {
      this.calibration.noseY = rawNoseY;
      this.calibration.hasNoseCal = true;
    }
    this.lastRaw = { yaw: rawYaw, pitch: rawPitch, roll: rawRoll, jawOpen: rawJaw, noseY: rawNoseY };

    // Mirror mode (default for front-facing laptop webcams, like looking in a mirror):
    // - Turn head to your LEFT  -> rawYaw > 0 -> mirrorSign = -1 -> angleX < 0 (avatar turns LEFT on screen!)
    // - Look UP                 -> rawPitch > 0 -> angleY > 0 (avatar looks UP on screen!)
    // - Tilt head to your LEFT  -> rawRoll > 0 -> mirrorSign = -1 -> angleZ < 0 (avatar tilts LEFT/CCW on screen!)
    // Unmirrored mode (mirror = false, third-person puppet view): left/right flips while up/down stays upright.
    const mirrorSign = settings.mirror ? -1 : 1;
    const headGain = settings.headGain;
    const exprGain = settings.expressionGain;

    // 1. Head & Body 3D orientation + subtle calibrated vertical Y translation
    const angleX = clamp((rawYaw - this.calibration.yaw) * 1.18 * headGain * mirrorSign, -30, 30);
    const angleY = clamp((rawPitch - this.calibration.pitch) * 1.28 * headGain, -30, 30);
    const angleZ = clamp((rawRoll - this.calibration.roll) * 1.08 * headGain * mirrorSign, -30, 30);
    const bodyPosY = clamp((this.calibration.noseY - rawNoseY) * 4.4 * headGain, -1, 1);

    // 2. Eyes (Blink + Wide + Smile Squint + Gaze)
    const blinkL = bs.eyeBlinkLeft ?? 0;
    const blinkR = bs.eyeBlinkRight ?? 0;
    const wideL = bs.eyeWideLeft ?? 0;
    const wideR = bs.eyeWideRight ?? 0;
    const squintL = bs.eyeSquintLeft ?? 0;
    const squintR = bs.eyeSquintRight ?? 0;

    const rawOpenL = clamp(1 - blinkL * 1.42 * exprGain + wideL * 0.42, 0, 1.25);
    const rawOpenR = clamp(1 - blinkR * 1.42 * exprGain + wideR * 0.42, 0, 1.25);
    const eyeLOpen = settings.mirror ? rawOpenR : rawOpenL;
    const eyeROpen = settings.mirror ? rawOpenL : rawOpenR;

    const smileEyeL = clamp((bs.mouthSmileLeft ?? 0) * 0.72 + squintL * 0.65, 0, 1);
    const smileEyeR = clamp((bs.mouthSmileRight ?? 0) * 0.72 + squintR * 0.65, 0, 1);

    const lookOutL = bs.eyeLookOutLeft ?? 0;
    const lookInL = bs.eyeLookInLeft ?? 0;
    const lookOutR = bs.eyeLookOutRight ?? 0;
    const lookInR = bs.eyeLookInRight ?? 0;
    // Positive when eyes look toward subject's physical LEFT (= mirror-LEFT), so * mirrorSign (-1) -> eyeBallX < 0 (screen LEFT)!
    const rawGazeToUserLeft = (lookOutL - lookInL + (lookInR - lookOutR)) * 0.5;
    const eyeBallX = clamp(rawGazeToUserLeft * 1.65 * exprGain * mirrorSign, -1, 1);

    const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const lookDown = ((bs.eyeLookDownLeft ?? 0) + (bs.eyeLookDownRight ?? 0)) * 0.5;
    const eyeBallY = clamp((lookUp - lookDown) * 1.35 * exprGain, -1, 1);

    // 3. Independent Eyebrows (Y, Angle, Form)
    const browInnerUp = bs.browInnerUp ?? 0;
    const browOuterUpL = bs.browOuterUpLeft ?? 0;
    const browOuterUpR = bs.browOuterUpRight ?? 0;
    const browDownL = bs.browDownLeft ?? 0;
    const browDownR = bs.browDownRight ?? 0;

    const bYL = clamp((browOuterUpL * 0.72 + browInnerUp * 0.52 - browDownL * 1.15) * 1.28, -1, 1);
    const bYR = clamp((browOuterUpR * 0.72 + browInnerUp * 0.52 - browDownR * 1.15) * 1.28, -1, 1);
    const bAngL = clamp((browInnerUp - browDownL) * 0.95, -1, 1);
    const bAngR = clamp((browInnerUp - browDownR) * 0.95, -1, 1);
    const bFrmL = clamp((browOuterUpL + browInnerUp * 0.5 - browDownL) * 0.85, -1, 1);
    const bFrmR = clamp((browOuterUpR + browInnerUp * 0.5 - browDownR) * 0.85, -1, 1);

    // 4. 5-Vowel Mouth (A/I/U/E/O) + Smile/Frown + Cheek Puff
    const mouthOpenY = clamp((rawJaw - this.calibration.jawOpen * 0.5) * 1.82 * exprGain, 0, 1);
    const smileAvg = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
    const frownAvg = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
    const mouthPucker = clamp((bs.mouthPucker ?? 0) * 1.48 * exprGain, 0, 1);
    const mouthFunnel = clamp((bs.mouthFunnel ?? 0) * 1.55 * exprGain, 0, 1);
    const mouthX = clamp(((bs.mouthLeft ?? 0) - (bs.mouthRight ?? 0)) * 1.5 * mirrorSign, -1, 1);
    const mouthForm = clamp(smileAvg * 1.45 - frownAvg * 1.15 - mouthPucker * 0.52, -1, 1);
    const cheekPuff = clamp((bs.cheekPuff ?? 0) * 1.55, 0, 1);
    const cheekBlush = clamp(0.18 + smileAvg * 0.65 + cheekPuff * 0.35 + (bs.cheekSquintLeft ?? 0) * 0.25, 0, 1);

    const rawParams: Partial<RigParams> = {
      angleX,
      angleY,
      angleZ,
      bodyAngleX: clamp(angleX * 0.36, -15, 15),
      bodyAngleY: clamp(angleY * 0.22, -10, 10),
      bodyAngleZ: clamp(angleZ * 0.4, -12, 12),
      bodyPosY,
      eyeLOpen,
      eyeROpen,
      eyeLSmile: settings.mirror ? smileEyeR : smileEyeL,
      eyeRSmile: settings.mirror ? smileEyeL : smileEyeR,
      eyeBallX,
      eyeBallY,
      browLY: settings.mirror ? bYR : bYL,
      browRY: settings.mirror ? bYL : bYR,
      browLAngle: settings.mirror ? bAngR : bAngL,
      browRAngle: settings.mirror ? bAngL : bAngR,
      browLForm: settings.mirror ? bFrmR : bFrmL,
      browRForm: settings.mirror ? bFrmL : bFrmR,
      mouthOpenY,
      mouthForm,
      mouthFunnel,
      mouthPucker,
      mouthX,
      cheekPuff,
      cheekBlush,
    };

    const baseCutoff = 0.65 + (1 - settings.smoothing) * 3.8;
    const baseBeta = 0.02 + (1 - settings.smoothing) * 0.14;

    for (const key of Object.keys(rawParams) as Array<keyof RigParams>) {
      const val = rawParams[key];
      if (typeof val !== 'number') continue;
      let f = this.filters.get(key);
      const isFastChannel = key.includes('eye') || key.includes('mouth');
      const cutoff = isFastChannel ? baseCutoff * 1.65 : baseCutoff;
      const beta = isFastChannel ? baseBeta * 1.8 : baseBeta;
      if (!f) {
        f = new OneEuroFilter(cutoff, beta);
        this.filters.set(key, f);
      } else {
        f.setParams(cutoff, beta);
      }
      this.smoothed[key] = f.filter(val, dt);
    }

    return {
      params: this.smoothed,
      telemetry: {
        active: true,
        loading: false,
        fps: this.currentFps,
        faceDetected: true,
        confidence: 0.97,
        headYaw: this.smoothed.angleX ?? angleX,
        headPitch: this.smoothed.angleY ?? angleY,
        headRoll: this.smoothed.angleZ ?? angleZ,
        jawOpen: this.smoothed.mouthOpenY ?? mouthOpenY,
        eyeBlinkL: blinkL,
        eyeBlinkR: blinkR,
        audioLevel: 0,
      },
    };
  }

  /**
   * Draw sleek 468-landmark point cloud & face contours onto the preview overlay canvas
   * (supports Privacy Mode where raw camera video is masked out).
   */
  public drawOverlay(
    canvas: HTMLCanvasElement,
    mirror: boolean,
    privacyMode: boolean
  ): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    if (privacyMode) {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, W, H);
    }

    const lms = this.latestLandmarks;
    if (!lms || lms.length === 0) return;

    const mapX = (nx: number) => (mirror ? (1 - nx) * W : nx * W);
    const mapY = (ny: number) => ny * H;

    // Subtle 468-point cloud
    ctx.fillStyle = privacyMode ? 'rgba(56, 189, 248, 0.55)' : 'rgba(56, 189, 248, 0.45)';
    for (let i = 0; i < lms.length; i += 2) {
      ctx.fillRect(mapX(lms[i].x) - 0.8, mapY(lms[i].y) - 0.8, 1.6, 1.6);
    }

    const strokeChain = (indices: number[], color: string, width = 1.4) => {
      ctx.beginPath();
      for (let i = 0; i < indices.length; i++) {
        const pt = lms[indices[i]];
        if (!pt) continue;
        const x = mapX(pt.x);
        const y = mapY(pt.y);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    };

    strokeChain(FACE_OVAL_INDICES, 'rgba(96, 165, 250, 0.72)', 1.2);
    strokeChain(LEFT_EYE_INDICES, 'rgba(34, 211, 238, 0.92)', 1.5);
    strokeChain(RIGHT_EYE_INDICES, 'rgba(34, 211, 238, 0.92)', 1.5);
    strokeChain(LIPS_OUTER_INDICES, 'rgba(251, 146, 60, 0.92)', 1.5);
  }
}
