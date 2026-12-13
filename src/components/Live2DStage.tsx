import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type {
  AvatarLandmarks,
  AvatarModel,
  MocapSettings,
  MocapTelemetry,
  MotionId,
  PhysicsOutputs,
  RigParams,
  ViewerSettings,
} from '../types/rig';
import { Live2DWebGL2Renderer, type CameraTransform } from '../engine/webgl2Renderer';
import { evaluateMotion, Live2DPhysicsEngine } from '../engine/physics';
import { MOTION_PRESETS } from '../engine/presets';
import type { MediaPipeFaceTracker } from '../mocap/faceTracker';
import type { AudioLipSyncAnalyzer } from '../mocap/audioLipSync';
import { useI18n } from '../i18n';

export type PresenterPiPBackground = 'dark' | 'light' | 'chroma';

export interface Live2DStageHandle {
  captureSnapshot: () => string | null;
  resetCamera: () => void;
  setZoomDelta: (factor: number) => void;
  triggerBlinkNow: () => void;
  startPresenterPiP: (bg: PresenterPiPBackground) => Promise<void>;
  setPresenterPiPBackground: (bg: PresenterPiPBackground) => void;
  stopPresenterPiP: () => Promise<void>;
}

interface Live2DStageProps {
  model: AvatarModel;
  manualParams: RigParams;
  settings: ViewerSettings;
  mocapSettings: MocapSettings;
  faceTrackerRef: React.MutableRefObject<MediaPipeFaceTracker>;
  audioAnalyzerRef: React.MutableRefObject<AudioLipSyncAnalyzer>;
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  activeMotion: { id: MotionId; startedAt: number } | null;
  highlightedPartId: string | null;
  /** When true (e.g. ?overlay=1), uses pure alpha transparent canvas suitable for OBS Browser Source. */
  overlayMode?: boolean;
  /** When true (?desktop=1 inside Electron transparent window), enables drag-move window, scroll resize, and global cursor gaze. */
  desktopMode?: boolean;
  /** Optional externally synced params (via BroadcastChannel from main Studio tab). */
  remoteParamsRef?: React.MutableRefObject<RigParams | null>;
  /** Optional global OS cursor coordinates streamed from Electron main process. */
  globalCursorRef?: React.MutableRefObject<{ nx: number; ny: number } | null>;
  onDesktopMoveWindow?: (dx: number, dy: number) => void;
  onDesktopResizeWindow?: (factor: number) => void;
  onFpsUpdate: (fps: number) => void;
  onZoomChange: (zoom: number) => void;
  onEffectiveParamsSample?: (params: RigParams) => void;
  /** High-frequency 60 FPS callback ref (updates live telemetry bars via DOM refs with zero React re-renders). */
  onLiveFrameRef?: React.MutableRefObject<((params: RigParams, phys: PhysicsOutputs) => void) | null>;
  /** High-frequency 60 FPS audio waveform callback ref (zero React re-renders). */
  onAudioBarsRef?: React.MutableRefObject<((bars: number[], vowel: string, level: number) => void) | null>;
  onDynamicZChange?: (swappedIds: string[]) => void;
  onPiPStateChange?: (active: boolean) => void;
  onTelemetrySample?: (telemetry: MocapTelemetry) => void;
  onLandmarksChange: (next: AvatarLandmarks) => void;
  onMotionComplete: () => void;
}

type LandmarkPinKey =
  | 'headPivot'
  | 'neckPivot'
  | 'headCenter'
  | 'eyeR'
  | 'eyeL'
  | 'nose'
  | 'mouth'
  | 'earR'
  | 'earL'
  | 'hairRootR'
  | 'hairRootL'
  | 'bustCenter';

const LANDMARK_PINS: Array<{ key: LandmarkPinKey; label: string; labelEn: string; color: string }> = [
  { key: 'headPivot', label: '头颈枢纽', labelEn: 'Head Pivot', color: '#f97316' },
  { key: 'neckPivot', label: '颈根支点', labelEn: 'Neck Base', color: '#ef4444' },
  { key: 'headCenter', label: '脸部中心', labelEn: 'Face Center', color: '#2563eb' },
  { key: 'eyeR', label: '右眼(画左)', labelEn: 'Eye (L)', color: '#06b6d4' },
  { key: 'eyeL', label: '左眼(画右)', labelEn: 'Eye (R)', color: '#06b6d4' },
  { key: 'nose', label: '鼻尖', labelEn: 'Nose', color: '#14b8a6' },
  { key: 'mouth', label: '嘴部', labelEn: 'Mouth', color: '#f59e0b' },
  { key: 'earR', label: '右耳', labelEn: 'Ear (L)', color: '#8b5cf6' },
  { key: 'earL', label: '左耳', labelEn: 'Ear (R)', color: '#8b5cf6' },
  { key: 'hairRootR', label: '右发根', labelEn: 'Hair Root (L)', color: '#6366f1' },
  { key: 'hairRootL', label: '左发根', labelEn: 'Hair Root (R)', color: '#6366f1' },
  { key: 'bustCenter', label: '胸部物理', labelEn: 'Bust Pivot', color: '#ec4899' },
];

export const Live2DStage = React.forwardRef<Live2DStageHandle, Live2DStageProps>(
  (
    {
      model,
      manualParams,
      settings,
      mocapSettings,
      faceTrackerRef,
      audioAnalyzerRef,
      overlayCanvasRef,
      activeMotion,
      highlightedPartId,
      overlayMode,
      desktopMode,
      remoteParamsRef,
      globalCursorRef,
      onDesktopMoveWindow,
      onDesktopResizeWindow,
      onFpsUpdate,
      onZoomChange,
      onEffectiveParamsSample,
      onLiveFrameRef,
      onAudioBarsRef,
      onDynamicZChange,
      onPiPStateChange,
      onTelemetrySample,
      onLandmarksChange,
      onMotionComplete,
    },
    ref
  ) => {
    const { isEn, tr } = useI18n();
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const rendererRef = useRef<Live2DWebGL2Renderer | null>(null);
    const physicsRef = useRef(new Live2DPhysicsEngine());

    // Always-on-top Picture-in-Picture presenter compositor refs
    const pipCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const pipVideoRef = useRef<HTMLVideoElement | null>(null);
    const pipBgRef = useRef<PresenterPiPBackground>('dark');
    const pipActiveRef = useRef(false);
    const pipWorkerRef = useRef<Worker | null>(null);
    const pipOnChangeRef = useRef(onPiPStateChange);
    pipOnChangeRef.current = onPiPStateChange;
    const stepFrameRef = useRef<((now: number) => void) | null>(null);

    const [webglError, setWebglError] = useState<string | null>(null);
    const initialCam: CameraTransform = desktopMode
      ? { panX: 0, panY: -0.06, zoom: 1.12 }
      : { panX: 0, panY: 0, zoom: 1.0 };
    const [cameraOverlay, setCameraOverlay] = useState<CameraTransform>(initialCam);
    const targetCameraRef = useRef<CameraTransform>({ ...initialCam });
    const cameraRef = useRef<CameraTransform>({ ...initialCam });
    const lastReportedZoomRef = useRef<number>(Math.round(initialCam.zoom * 100));
    const desktopMoveRef = useRef(onDesktopMoveWindow);
    desktopMoveRef.current = onDesktopMoveWindow;
    const desktopResizeRef = useRef(onDesktopResizeWindow);
    desktopResizeRef.current = onDesktopResizeWindow;
    const desktopDragRef = useRef<{ active: boolean; lastScreenX: number; lastScreenY: number }>({
      active: false,
      lastScreenX: 0,
      lastScreenY: 0,
    });

    const modelRef = useRef(model);
    modelRef.current = model;
    const manualParamsRef = useRef(manualParams);
    manualParamsRef.current = manualParams;
    const settingsRef = useRef(settings);
    settingsRef.current = settings;
    const mocapSettingsRef = useRef(mocapSettings);
    mocapSettingsRef.current = mocapSettings;
    const activeMotionRef = useRef(activeMotion);
    activeMotionRef.current = activeMotion;
    const highlightedRef = useRef(highlightedPartId);
    highlightedRef.current = highlightedPartId;
    const onDynamicZChangeRef = useRef(onDynamicZChange);
    onDynamicZChangeRef.current = onDynamicZChange;
    const lastDynamicZKeyRef = useRef('');
    const manualBlinkTriggerRef = useRef(false);

    const smoothParamsRef = useRef<RigParams>({ ...manualParams });
    const pointerRef = useRef({ active: false, nx: 0, ny: 0, lastMovedAt: 0 });
    const dragRef = useRef({
      mode: 'none' as 'none' | 'look' | 'pan',
      startX: 0,
      startY: 0,
      moved: false,
      origPanX: 0,
      origPanY: 0,
    });
    const [draggingPin, setDraggingPin] = useState<LandmarkPinKey | null>(null);

    const stopBgWorker = () => {
      if (pipWorkerRef.current) {
        pipWorkerRef.current.terminate();
        pipWorkerRef.current = null;
      }
    };

    const startBgWorker = () => {
      stopBgWorker();
      try {
        const blob = new Blob(['setInterval(() => postMessage(1), 20);'], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        const w = new Worker(url);
        URL.revokeObjectURL(url);
        w.onmessage = () => {
          if (document.hidden && pipActiveRef.current) {
            stepFrameRef.current?.(performance.now());
          }
        };
        pipWorkerRef.current = w;
      } catch {
        // Fallback if Worker blocked
      }
    };

    const stopPresenterPiP = async () => {
      pipActiveRef.current = false;
      stopBgWorker();
      pipOnChangeRef.current?.(false);
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        }
      } catch {
        // ignore if already exited
      }
      const v = pipVideoRef.current;
      if (v) {
        v.pause();
        const stream = v.srcObject as MediaStream | null;
        stream?.getTracks().forEach((t) => t.stop());
        v.srcObject = null;
      }
    };

    const startPresenterPiP = async (bg: PresenterPiPBackground) => {
      pipBgRef.current = bg;
      if (!document.pictureInPictureEnabled) {
        throw new Error('当前浏览器不支持画中画浮窗 (Picture-in-Picture)，建议使用 Chrome / Edge / Safari');
      }

      if (!pipCanvasRef.current) {
        const pc = document.createElement('canvas');
        pc.width = 640;
        pc.height = 640;
        pipCanvasRef.current = pc;
      }
      if (!pipVideoRef.current) {
        const pv = document.createElement('video');
        pv.muted = true;
        pv.playsInline = true;
        pv.style.position = 'fixed';
        pv.style.width = '1px';
        pv.style.height = '1px';
        pv.style.opacity = '0.001';
        pv.style.pointerEvents = 'none';
        pv.style.bottom = '0';
        pv.style.right = '0';
        pv.addEventListener('leavepictureinpicture', () => {
          pipActiveRef.current = false;
          stopBgWorker();
          pipOnChangeRef.current?.(false);
        });
        document.body.appendChild(pv);
        pipVideoRef.current = pv;
      }

      // Draw one initial frame onto the PiP compositor before requesting PiP
      const srcCanvas = canvasRef.current;
      const pc = pipCanvasRef.current;
      const pctx = pc.getContext('2d');
      if (srcCanvas && pctx) {
        pctx.fillStyle = bg === 'chroma' ? '#00d62b' : bg === 'light' ? '#eef0f4' : '#14161c';
        pctx.fillRect(0, 0, pc.width, pc.height);
        pctx.drawImage(srcCanvas, 0, 0, pc.width, pc.height);
      }

      const pv = pipVideoRef.current;
      if (!pv.srcObject) {
        const stream = pc.captureStream(60);
        pv.srcObject = stream;
      }
      await pv.play();
      pipActiveRef.current = true;
      startBgWorker();
      if (document.pictureInPictureElement !== pv) {
        await pv.requestPictureInPicture();
      }
      pipOnChangeRef.current?.(true);
    };

    useImperativeHandle(ref, () => ({
      captureSnapshot: () => rendererRef.current?.captureSnapshot() ?? null,
      resetCamera: () => {
        targetCameraRef.current = { panX: 0, panY: 0, zoom: 1.0 };
      },
      setZoomDelta: (factor: number) => {
        const t = targetCameraRef.current;
        const z = Math.max(0.42, Math.min(3.4, t.zoom * factor));
        targetCameraRef.current = { ...t, zoom: z };
      },
      triggerBlinkNow: () => {
        manualBlinkTriggerRef.current = true;
      },
      startPresenterPiP,
      setPresenterPiPBackground: (bg: PresenterPiPBackground) => {
        pipBgRef.current = bg;
      },
      stopPresenterPiP,
    }));

    useEffect(() => {
      if (activeMotion?.id === 'bounce') {
        physicsRef.current.triggerBounce(1.12);
      }
    }, [activeMotion]);

    useEffect(() => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) return;

      let renderer: Live2DWebGL2Renderer;
      try {
        renderer = new Live2DWebGL2Renderer(canvas);
        rendererRef.current = renderer;
        setWebglError(null);
      } catch (err: any) {
        setWebglError(err?.message || 'WebGL2 初始化失败');
        return;
      }

      renderer.syncModel(modelRef.current);

      let rafId = 0;
      let lastTime = performance.now();
      let fpsFrames = 0;
      let fpsLastReport = performance.now();
      let lastUiSync = 0;
      let lastRemoteEmit = 0;

      // Auto-blink state machine (asymmetric anime blink: crisp 65ms close -> airy 115ms lift!)
      let nextBlinkAt = performance.now() + 2200;
      let blinkStartAt = -1;
      const blinkDuration = 185;

      // Natural idle eye micro-saccade state (keeps gaze gently alive when pointer rests)
      let nextGlanceAt = performance.now() + 1200;
      let glanceTargetX = 0;
      let glanceTargetY = 0;
      let glanceCurX = 0;
      let glanceCurY = 0;

      const handleResize = () => {
        const rect = container.getBoundingClientRect();
        // Keep desktop pet crisp while trimming GPU fill-rate by ~44% when both Web & Desktop Pet run side-by-side
        const maxDpr = overlayMode ? 1.5 : 2;
        const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
        renderer.resize(rect.width, rect.height, dpr);
      };
      handleResize();
      const ro = new ResizeObserver(handleResize);
      ro.observe(container);

      // Non-passive smooth exponential cursor-anchored wheel / trackpad pinch zoom
      const onWheelNative = (e: WheelEvent) => {
        e.preventDefault();
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        // Normalize deltaY across smooth trackpad pixels (mode 0), mouse wheel lines (mode 1), and page (mode 2)
        let dy = e.deltaY;
        if (e.deltaMode === 1) dy *= 28;
        else if (e.deltaMode === 2) dy *= 320;

        // Clamp large jumps from notched mouse wheels for silky precision
        const clamped = Math.max(-130, Math.min(130, dy));
        // Gentle exponential curve: trackpad pinch (ctrlKey) slightly brisker, normal wheel silky-fine
        const sensitivity = e.ctrlKey ? 0.0052 : 0.00145;
        const factor = Math.exp(-clamped * sensitivity);

        // In transparent macOS desktop avatar mode, scroll wheel resizes the floating cutout window itself!
        if (desktopMode && desktopResizeRef.current) {
          desktopResizeRef.current(factor);
          return;
        }

        const prev = targetCameraRef.current;
        const nextZoom = Math.max(0.42, Math.min(3.4, prev.zoom * factor));
        const ratio = nextZoom / Math.max(0.01, prev.zoom);

        // Anchor zoom smoothly toward cursor clip-space coordinate
        const maxPan = Math.max(2.2, nextZoom * 1.45);
        const clipX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        const clipY = 1 - ((e.clientY - rect.top) / rect.height) * 2;
        const nextPanX = Math.max(-maxPan, Math.min(maxPan, clipX - (clipX - prev.panX) * ratio));
        const nextPanY = Math.max(-maxPan, Math.min(maxPan, clipY - (clipY - prev.panY) * ratio));

        targetCameraRef.current = { zoom: nextZoom, panX: nextPanX, panY: nextPanY };
      };
      container.addEventListener('wheel', onWheelNative, { passive: false });

      const stepFrame = (now: number) => {
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        const tSec = now * 0.001;

        const s = settingsRef.current;
        const ms = mocapSettingsRef.current;
        const base = manualParamsRef.current;
        const remote = remoteParamsRef?.current;
        const target: RigParams = remote ? { ...remote } : { ...base };

        // 1) Organic Thoracic Breathing + Living Idle Liveliness (skipped if mirroring remote BroadcastChannel frame)
        const isLiveWebcamCheck = s.trackingMode === 'webcam' && faceTrackerRef.current.isRunning();
        if (!remote && s.autoBreath) {
          // Asymmetric human breathing cycle (~3.45s): gentle full inhale, relaxed exhale
          const breathWave = Math.pow(0.5 - 0.5 * Math.cos(tSec * 1.82), 1.35);
          // 0.35s phase-lagged secondary wave for head nod, brow lift, and hair float
          const breathLag = Math.pow(0.5 - 0.5 * Math.cos(tSec * 1.82 - 0.62), 1.35);
          target.breath = Math.min(1, Math.max(0, base.breath * 0.45 + breathWave * 0.85));

          // Subtle ambient studio breeze keeps twin-tails, side locks & ahoge floating alive
          const ambientWind = 0.24 + 0.16 * (0.5 + 0.5 * Math.sin(tSec * 0.85)) + 0.08 * Math.sin(tSec * 2.1 + 0.7);
          target.wind = Math.max(target.wind, ambientWind);

          // Apply organic living body/head/eye micro-motion in non-manual, non-webcam modes
          if (s.trackingMode !== 'manual' && !isLiveWebcamCheck) {
            const idleSinceMs = now - pointerRef.current.lastMovedAt;
            const idleWeight =
              s.trackingMode === 'cursor' && pointerRef.current.active
                ? Math.min(1, Math.max(0.38, (idleSinceMs - 600) / 1600))
                : 1.0;

            // Multi-harmonic non-repeating gentle sway (never looks robotic or frozen!)
            const idleYaw = (Math.sin(tSec * 0.56) * 3.8 + Math.sin(tSec * 1.17 + 0.8) * 1.6) * idleWeight;
            const idlePitch = ((breathLag - 0.42) * 4.4 + Math.sin(tSec * 0.42 + 1.3) * 1.8) * idleWeight;
            const idleRoll = (Math.sin(tSec * 0.48 + 2.1) * 4.2 + Math.cos(tSec * 0.93) * 1.3) * idleWeight;

            target.angleX = Math.max(-30, Math.min(30, target.angleX + idleYaw));
            target.angleY = Math.max(-30, Math.min(30, target.angleY + idlePitch));
            target.angleZ = Math.max(-30, Math.min(30, target.angleZ + idleRoll));
            target.bodyAngleX = Math.max(-15, Math.min(15, target.bodyAngleX + Math.sin(tSec * 0.56 - 0.48) * 2.6 * idleWeight));
            target.bodyAngleY = Math.max(-10, Math.min(10, target.bodyAngleY + (breathWave - 0.42) * 3.2 * idleWeight));
            target.bodyAngleZ = Math.max(-12, Math.min(12, target.bodyAngleZ + Math.sin(tSec * 0.48 + 1.55) * 2.2 * idleWeight));
            // Subtle everyday vertical breathing float (~±6px max, organic and never distracting)
            target.bodyPosY = Math.max(
              -1,
              Math.min(1, target.bodyPosY + ((breathWave - 0.46) * 0.44 + Math.sin(tSec * 0.78 + 0.5) * 0.12) * idleWeight)
            );
            // Natural breathing-coupled arm sway with slight L/R phase lag (alive & supple, never mechanical)
            const armBreathWaveL = (breathLag - 0.46) * 0.42 + Math.sin(tSec * 0.88 + 0.25) * 0.11;
            const armBreathWaveR = (breathLag - 0.46) * 0.42 + Math.sin(tSec * 0.88 + 0.92) * 0.11;
            target.armL = Math.max(-1, Math.min(1, target.armL + armBreathWaveL * idleWeight));
            target.armR = Math.max(-1, Math.min(1, target.armR + armBreathWaveR * idleWeight));
            target.browLY = Math.max(-1, Math.min(1, target.browLY + (breathLag - 0.42) * 0.11));
            target.browRY = Math.max(-1, Math.min(1, target.browRY + (breathLag - 0.42) * 0.11));

            // Natural eye micro-saccades when cursor is resting (adds instant "spark of life"!)
            if (now >= nextGlanceAt) {
              const returnCenter = Math.random() < 0.45;
              glanceTargetX = returnCenter ? 0 : (Math.random() - 0.5) * 0.58;
              glanceTargetY = returnCenter ? 0 : (Math.random() - 0.5) * 0.30;
              nextGlanceAt = now + (returnCenter ? 1900 + Math.random() * 1800 : 1200 + Math.random() * 1600);
            }
            const gAlpha = 1 - Math.exp(-9.5 * dt);
            glanceCurX += (glanceTargetX - glanceCurX) * gAlpha;
            glanceCurY += (glanceTargetY - glanceCurY) * gAlpha;

            if (s.trackingMode === 'cursor' && idleWeight > 0.55) {
              const gw = (idleWeight - 0.55) / 0.45;
              target.eyeBallX = Math.max(-1, Math.min(1, target.eyeBallX + glanceCurX * gw));
              target.eyeBallY = Math.max(-1, Math.min(1, target.eyeBallY + glanceCurY * gw));
              target.angleX = Math.max(-30, Math.min(30, target.angleX + glanceCurX * 5.2 * gw));
              target.angleY = Math.max(-30, Math.min(30, target.angleY + glanceCurY * 3.2 * gw));
            }
          } else if (s.trackingMode === 'manual') {
            // In Manual mode keep sliders exact, only apply subtle thoracic breathing float
            target.bodyAngleY = Math.max(-10, Math.min(10, target.bodyAngleY + (breathWave - 0.45) * 1.4));
            target.bodyPosY = Math.max(-1, Math.min(1, target.bodyPosY + (breathWave - 0.46) * 0.18));
          }
        }

        // 2) Tracking Mode Drive (skipped when mirroring remote studio BroadcastChannel)
        let mocapTelemetry: MocapTelemetry | null = null;
        const tracker = faceTrackerRef.current;
        const audio = audioAnalyzerRef.current;

        if (!remote && s.trackingMode === 'webcam' && tracker.isRunning()) {
          const { params: mp, telemetry } = tracker.step(ms);
          mocapTelemetry = telemetry;
          if (mp) {
            Object.assign(target, mp);
            // Couple arms organically to live breathing + upper-body lean while on webcam mocap
            const breathArm = s.autoBreath ? (target.breath - 0.46) * 0.36 : 0;
            const leanArm = (target.bodyAngleX / 15) * 0.16;
            const hopArm = (target.bodyPosY ?? 0) * 0.14;
            target.armL = Math.max(-1, Math.min(1, target.armL + breathArm - leanArm + hopArm));
            target.armR = Math.max(-1, Math.min(1, target.armR + breathArm + leanArm + hopArm));
          }
          if (overlayCanvasRef.current && (ms.showLandmarks || ms.privacyMode)) {
            tracker.drawOverlay(overlayCanvasRef.current, ms.mirror, ms.privacyMode);
          } else if (overlayCanvasRef.current) {
            const ctx = overlayCanvasRef.current.getContext('2d');
            ctx?.clearRect(0, 0, overlayCanvasRef.current.width, overlayCanvasRef.current.height);
          }
        } else if (!remote && s.trackingMode === 'demo') {
          // Lively autonomous showcase choreography (demonstrates 2.5D parallax, eye gaze, brow & AEIOU!)
          target.angleX = Math.sin(tSec * 0.72) * 19 + Math.sin(tSec * 1.45) * 4;
          target.angleY = Math.sin(tSec * 0.54 + 0.8) * 12;
          target.angleZ = Math.sin(tSec * 0.62 + 1.4) * 10;
          target.bodyAngleX = target.angleX * 0.34;
          target.bodyAngleZ = target.angleZ * 0.38;
          target.bodyPosY = Math.sin(tSec * 1.15 + 0.4) * 0.36;
          target.armL = Math.sin(tSec * 1.15) * 0.28 + (target.breath - 0.45) * 0.24;
          target.armR = Math.sin(tSec * 1.15 + 0.65) * 0.28 + (target.breath - 0.45) * 0.24;
          target.eyeBallX = Math.sin(tSec * 1.15) * 0.78;
          target.eyeBallY = Math.cos(tSec * 0.86) * 0.45;
          target.browLY = Math.sin(tSec * 0.9) * 0.28;
          target.browRY = Math.sin(tSec * 0.9) * 0.28;
          const talkBurst = Math.max(0, Math.sin(tSec * 0.65) - 0.15) * 1.15;
          if (talkBurst > 0.05) {
            target.mouthOpenY = Math.min(0.82, talkBurst * (0.45 + 0.55 * Math.abs(Math.sin(tSec * 6.5))));
            target.mouthForm = 0.3 + 0.45 * Math.sin(tSec * 2.8);
            target.mouthFunnel = Math.max(0, Math.sin(tSec * 3.1 + 1.2) * 0.42);
          }
        } else if (!remote && s.trackingMode === 'cursor' && (pointerRef.current.active || globalCursorRef?.current)) {
          const srcPt = pointerRef.current.active ? pointerRef.current : globalCursorRef!.current!;
          const { nx, ny } = srcPt;
          const r = Math.hypot(nx, ny);
          const soft = r > 1e-4 ? Math.tanh(r * 1.05) / r : 0;
          const mx = nx * soft;
          const my = ny * soft;
          const amp = pointerRef.current.active ? 1.0 : 0.72;
          target.angleX = Math.max(-30, Math.min(30, target.angleX + mx * 21 * amp));
          target.angleY = Math.max(-30, Math.min(30, target.angleY - my * 16 * amp));
          target.angleZ = Math.max(-30, Math.min(30, target.angleZ + mx * 6.5 * amp));
          target.eyeBallX = Math.max(-1, Math.min(1, base.eyeBallX + mx * 0.94 * amp));
          target.eyeBallY = Math.max(-1, Math.min(1, base.eyeBallY - my * 0.82 * amp));
          target.bodyAngleX = Math.max(-15, Math.min(15, target.bodyAngleX + mx * 5.0 * amp));
          target.bodyAngleZ = Math.max(-12, Math.min(12, target.bodyAngleZ + mx * 2.5 * amp));
          target.bodyPosY = Math.max(-1, Math.min(1, target.bodyPosY - my * 0.20 * amp));
          target.armL = Math.max(-1, Math.min(1, target.armL + (-mx * 0.16 - my * 0.10) * amp));
          target.armR = Math.max(-1, Math.min(1, target.armR + (mx * 0.16 - my * 0.10) * amp));
        }

        // 3) Audio 5-Vowel Lip-Sync Fusion (supports live Mic AND local audio file playback!)
        const audioActive = (ms.audioLipSync && audio.isMicRunning()) || audio.isFilePlaying();
        if (audioActive) {
          const a = audio.sample();
          onAudioBarsRef?.current?.(a.bars, a.vowel, a.level);
          if (a.open > 0.04) {
            target.mouthOpenY = Math.max(target.mouthOpenY, a.open);
            target.mouthForm = a.form;
            target.mouthFunnel = Math.max(target.mouthFunnel, a.funnel * 0.85);
            target.mouthPucker = Math.max(target.mouthPucker, a.pucker * 0.85);
          }
          if (mocapTelemetry) {
            mocapTelemetry.audioLevel = a.level;
          } else {
            mocapTelemetry = {
              active: false,
              loading: false,
              fps: 0,
              faceDetected: false,
              confidence: 0,
              headYaw: target.angleX,
              headPitch: target.angleY,
              headRoll: target.angleZ,
              jawOpen: a.open,
              eyeBlinkL: 0,
              eyeBlinkR: 0,
              audioLevel: a.level,
            };
          }
        } else {
          onAudioBarsRef?.current?.([], 'closed', 0);
        }

        // 4) Procedural Motion Override
        const motion = activeMotionRef.current;
        if (motion) {
          const preset = MOTION_PRESETS.find((m) => m.id === motion.id);
          const dur = preset?.durationMs || 1500;
          const t = (now - motion.startedAt) / dur;
          if (t >= 1) {
            onMotionComplete();
          } else {
            const ov = evaluateMotion(motion.id, t);
            if (ov.angleX !== undefined) target.angleX = Math.max(-30, Math.min(30, target.angleX + ov.angleX));
            if (ov.angleY !== undefined) target.angleY = Math.max(-30, Math.min(30, target.angleY + ov.angleY));
            if (ov.angleZ !== undefined) target.angleZ = Math.max(-30, Math.min(30, target.angleZ + ov.angleZ));
            if (ov.bodyAngleZ !== undefined)
              target.bodyAngleZ = Math.max(-12, Math.min(12, target.bodyAngleZ + ov.bodyAngleZ));
            if (ov.armL !== undefined) target.armL = Math.max(-1, Math.min(1, target.armL + ov.armL));
            if (ov.armR !== undefined) target.armR = Math.max(-1, Math.min(1, target.armR + ov.armR));
            if (ov.mouthOpenY !== undefined) target.mouthOpenY = Math.max(target.mouthOpenY, ov.mouthOpenY);
            if (ov.mouthForm !== undefined) target.mouthForm = ov.mouthForm;
            if (ov.mouthFunnel !== undefined) target.mouthFunnel = Math.max(target.mouthFunnel, ov.mouthFunnel);
            if (ov.browLY !== undefined) target.browLY = Math.max(-1, Math.min(1, target.browLY + ov.browLY));
            if (ov.browRY !== undefined) target.browRY = Math.max(-1, Math.min(1, target.browRY + ov.browRY));
            if (ov.eyeBallX !== undefined) target.eyeBallX = Math.max(-1, Math.min(1, target.eyeBallX + ov.eyeBallX));
            if (ov.wind !== undefined) target.wind = Math.max(target.wind, ov.wind);
          }
        }

        // 5) Asymmetric Natural Anime Auto-Blink (fast close, airy open + cute double-blink + subtle brow dip!)
        const forceBlink = manualBlinkTriggerRef.current;
        if (forceBlink) {
          manualBlinkTriggerRef.current = false;
          blinkStartAt = now;
        }
        if (
          !remote &&
          (s.autoBlink || blinkStartAt >= 0) &&
          !(s.trackingMode === 'webcam' && mocapTelemetry?.faceDetected && !forceBlink)
        ) {
          if (s.autoBlink && blinkStartAt < 0 && now >= nextBlinkAt) blinkStartAt = now;
          if (blinkStartAt >= 0) {
            const bt = (now - blinkStartAt) / blinkDuration;
            if (bt >= 1) {
              blinkStartAt = -1;
              const rate = s.blinkRate || 'normal';
              const minGap = rate === 'lively' ? 1100 : rate === 'calm' ? 4200 : 2200;
              const randGap = rate === 'lively' ? 1600 : rate === 'calm' ? 3000 : 2900;
              const dblProb = rate === 'lively' ? 0.34 : rate === 'calm' ? 0.12 : 0.25;
              const dbl = Math.random() < dblProb;
              nextBlinkAt = now + (dbl ? 210 : minGap + Math.random() * randGap);
            } else {
              // Fast crisp shut (0..0.34), tiny hold, soft airy reopen (0.38..1.0)
              const closeAmt =
                bt < 0.34
                  ? Math.sin((bt / 0.34) * (Math.PI * 0.5))
                  : bt < 0.42
                    ? 1
                    : Math.pow(Math.cos(((bt - 0.42) / 0.58) * (Math.PI * 0.5)), 1.25);
              target.eyeLOpen *= 1 - closeAmt;
              target.eyeROpen *= 1 - closeAmt;
              // Organic brow micro-dip coupled with blink
              target.browLY = Math.max(-1, target.browLY - closeAmt * 0.055);
              target.browRY = Math.max(-1, target.browRY - closeAmt * 0.055);
            }
          }
        }

        // 6) Exponential smoothing (bypasses lag in webcam mode; uses silky 60FPS interpolation when driven by 30Hz remote sync!)
        const isLiveWebcam = s.trackingMode === 'webcam' && mocapTelemetry?.faceDetected;
        const isRemoteDriven = Boolean(remote);
        const lerpFast = isLiveWebcam
          ? 1 - Math.exp(-36 * dt)
          : isRemoteDriven
          ? 1 - Math.exp(-24 * dt)
          : 1 - Math.exp(-19 * dt);
        const lerpMed = isLiveWebcam
          ? 1 - Math.exp(-26 * dt)
          : isRemoteDriven
          ? 1 - Math.exp(-20 * dt)
          : 1 - Math.exp(-12 * dt);
        const lerpHead = isLiveWebcam
          ? 1 - Math.exp(-24 * dt)
          : isRemoteDriven
          ? 1 - Math.exp(-20 * dt)
          : 1 - Math.exp(-9 * dt);
        const sp = smoothParamsRef.current;

        sp.angleX += (target.angleX - sp.angleX) * lerpHead;
        sp.angleY += (target.angleY - sp.angleY) * lerpHead;
        sp.angleZ += (target.angleZ - sp.angleZ) * lerpHead;
        sp.bodyAngleX += (target.bodyAngleX - sp.bodyAngleX) * lerpHead;
        sp.bodyAngleY += (target.bodyAngleY - sp.bodyAngleY) * lerpHead;
        sp.bodyAngleZ += (target.bodyAngleZ - sp.bodyAngleZ) * lerpHead;
        sp.bodyPosY += (target.bodyPosY - sp.bodyPosY) * lerpHead;
        sp.armL += (target.armL - sp.armL) * lerpHead;
        sp.armR += (target.armR - sp.armR) * lerpHead;
        sp.breath += (target.breath - sp.breath) * lerpMed;

        sp.eyeLOpen += (target.eyeLOpen - sp.eyeLOpen) * lerpFast;
        sp.eyeROpen += (target.eyeROpen - sp.eyeROpen) * lerpFast;
        sp.eyeLSmile += (target.eyeLSmile - sp.eyeLSmile) * lerpMed;
        sp.eyeRSmile += (target.eyeRSmile - sp.eyeRSmile) * lerpMed;
        sp.eyeBallX += (target.eyeBallX - sp.eyeBallX) * lerpFast;
        sp.eyeBallY += (target.eyeBallY - sp.eyeBallY) * lerpFast;
        sp.eyeSparkle += (target.eyeSparkle - sp.eyeSparkle) * lerpMed;

        sp.browLY += (target.browLY - sp.browLY) * lerpMed;
        sp.browRY += (target.browRY - sp.browRY) * lerpMed;
        sp.browLAngle += (target.browLAngle - sp.browLAngle) * lerpMed;
        sp.browRAngle += (target.browRAngle - sp.browRAngle) * lerpMed;
        sp.browLForm += (target.browLForm - sp.browLForm) * lerpMed;
        sp.browRForm += (target.browRForm - sp.browRForm) * lerpMed;

        sp.mouthOpenY += (target.mouthOpenY - sp.mouthOpenY) * lerpFast;
        sp.mouthForm += (target.mouthForm - sp.mouthForm) * lerpFast;
        sp.mouthFunnel += (target.mouthFunnel - sp.mouthFunnel) * lerpFast;
        sp.mouthPucker += (target.mouthPucker - sp.mouthPucker) * lerpFast;
        sp.mouthX += (target.mouthX - sp.mouthX) * lerpFast;
        sp.cheekPuff += (target.cheekPuff - sp.cheekPuff) * lerpMed;
        sp.cheekBlush += (target.cheekBlush - sp.cheekBlush) * lerpMed;

        sp.physicsStrength = target.physicsStrength;
        sp.hairStiffness = target.hairStiffness;
        sp.airDamping = target.airDamping;
        sp.eyeJellyStrength = target.eyeJellyStrength;
        sp.wind += (target.wind - sp.wind) * lerpMed;

        // 7) Step Multi-Chain Physics & Eye Jelly
        const physOut = physicsRef.current.step(sp, dt, s.physicsEnabled);

        // 7b) Smooth 60 FPS Inertial Camera Zoom & Pan (crisp 1:1 tracking while dragging, silky easing on release)
        {
          const zoomLerp = 1 - Math.exp(-15.5 * dt);
          const panLerp = dragRef.current.mode === 'pan' ? 1 - Math.exp(-34 * dt) : 1 - Math.exp(-16.5 * dt);
          const cur = cameraRef.current;
          const tgt = targetCameraRef.current;
          cur.zoom += (tgt.zoom - cur.zoom) * zoomLerp;
          cur.panX += (tgt.panX - cur.panX) * panLerp;
          cur.panY += (tgt.panY - cur.panY) * panLerp;
          if (Math.abs(tgt.zoom - cur.zoom) < 0.0004) cur.zoom = tgt.zoom;
          if (Math.abs(tgt.panX - cur.panX) < 0.0004) cur.panX = tgt.panX;
          if (Math.abs(tgt.panY - cur.panY) < 0.0004) cur.panY = tgt.panY;

          const zoomPct = Math.round(cur.zoom * 100);
          if (zoomPct !== lastReportedZoomRef.current) {
            lastReportedZoomRef.current = zoomPct;
            onZoomChange(cur.zoom);
          }
        }

        // 7c) Push 60 FPS live parameter + physics telemetry directly into DOM-ref subscriber (zero React re-renders!)
        onLiveFrameRef?.current?.(sp, physOut);

        // 7d) Emit 30 Hz sync stream independently from 90ms React UI throttle for silky cross-process mocap!
        if (onEffectiveParamsSample && now - lastRemoteEmit >= 32) {
          lastRemoteEmit = now;
          onEffectiveParamsSample({ ...sp });
        }

        // 8) Render WebGL2 3-Pass Stencil & 4x4 Bezier Frame
        // Skip redundant GPU rendering when main Studio tab is completely hidden in background (frees 100% GPU for Desktop Pet!)
        const skipHiddenRender = !overlayMode && document.hidden && !pipActiveRef.current;
        if (!skipHiddenRender) {
          renderer.render(modelRef.current, sp, physOut, cameraRef.current, {
            showMesh: s.showMesh,
            showDeformers: s.showDeformers,
            explodedView: s.explodedView,
            soloPartId: s.soloPartId,
            highlightedPartId: highlightedRef.current,
            glueEnabled: s.glueEnabled,
            clippingMasksEnabled: s.clippingMasksEnabled,
            dynamicDrawOrder: s.dynamicDrawOrder,
            bangsShadow: s.bangsShadow,
            eyeThroughBangs: s.eyeThroughBangs,
          });
        }

        // 8b) Composite into Always-On-Top Presenter PiP canvas (smart bust-up framing for streamer overlay!)
        if (pipActiveRef.current && pipCanvasRef.current && canvas.width > 0 && canvas.height > 0) {
          const pc = pipCanvasRef.current;
          const pctx = pc.getContext('2d');
          if (pctx) {
            const bg = pipBgRef.current;
            if (bg === 'chroma') {
              pctx.fillStyle = '#00d62b';
              pctx.fillRect(0, 0, pc.width, pc.height);
            } else if (bg === 'light') {
              const g = pctx.createRadialGradient(pc.width * 0.5, pc.height * 0.36, 20, pc.width * 0.5, pc.height * 0.5, pc.width * 0.72);
              g.addColorStop(0, '#ffffff');
              g.addColorStop(1, '#e6e9ef');
              pctx.fillStyle = g;
              pctx.fillRect(0, 0, pc.width, pc.height);
            } else {
              const g = pctx.createRadialGradient(pc.width * 0.5, pc.height * 0.36, 20, pc.width * 0.5, pc.height * 0.5, pc.width * 0.72);
              g.addColorStop(0, '#222530');
              g.addColorStop(1, '#101116');
              pctx.fillStyle = g;
              pctx.fillRect(0, 0, pc.width, pc.height);
            }
            // Frame upper 74% bust-up centered cleanly inside square PiP window
            const cropSize = Math.min(canvas.width, canvas.height * 0.76);
            const sx = (canvas.width - cropSize) * 0.5;
            const sy = Math.max(0, canvas.height * 0.02);
            pctx.drawImage(canvas, sx, sy, cropSize, cropSize, 0, 0, pc.width, pc.height);
          }
        }

        // 9) Live FPS & UI telemetry
        fpsFrames++;
        if (now - fpsLastReport >= 450) {
          onFpsUpdate(Math.round((fpsFrames * 1000) / (now - fpsLastReport)));
          fpsFrames = 0;
          fpsLastReport = now;
        }

        if (now - lastUiSync > 90) {
          lastUiSync = now;
          if (s.editLandmarks) {
            setCameraOverlay({ ...cameraRef.current });
          }
          if (onDynamicZChangeRef.current) {
            const dynIds = renderer.getActiveDynamicZIds();
            const key = dynIds.join(',');
            if (key !== lastDynamicZKeyRef.current) {
              lastDynamicZKeyRef.current = key;
              onDynamicZChangeRef.current([...dynIds]);
            }
          }
          if (mocapTelemetry) onTelemetrySample?.(mocapTelemetry);
        }
      };

      stepFrameRef.current = stepFrame;
      const tick = (now: number) => {
        rafId = requestAnimationFrame(tick);
        stepFrame(now);
      };
      rafId = requestAnimationFrame(tick);

      return () => {
        cancelAnimationFrame(rafId);
        stepFrameRef.current = null;
        void stopPresenterPiP();
        if (pipVideoRef.current?.parentElement) {
          pipVideoRef.current.parentElement.removeChild(pipVideoRef.current);
          pipVideoRef.current = null;
        }
        container.removeEventListener('wheel', onWheelNative);
        ro.disconnect();
        renderer.dispose();
        rendererRef.current = null;
      };
    }, []);

    useEffect(() => {
      rendererRef.current?.syncModel(model);
    }, [model]);

    // Convert normalized [0..1] model coordinates <-> stage CSS percentage matching VERT_SRC
    const normToStagePercent = (nx: number, ny: number): { left: string; top: string } => {
      const el = containerRef.current;
      if (!el) return { left: `${nx * 100}%`, top: `${ny * 100}%` };
      const rect = el.getBoundingClientRect();
      const modelAspect = (model.width || 864) / Math.max(1, model.height || 1152);
      const viewAspect = rect.width / Math.max(1, rect.height);
      let sx = 0.94;
      let sy = 0.94;
      if (viewAspect > modelAspect) sx *= modelAspect / viewAspect;
      else sy *= viewAspect / modelAspect;

      const cam = cameraOverlay;
      const clipX = (nx * 2 - 1) * sx * cam.zoom + cam.panX;
      const clipY = -(ny * 2 - 1) * sy * cam.zoom + cam.panY;
      return {
        left: `${((clipX + 1) * 0.5) * 100}%`,
        top: `${((1 - clipY) * 0.5) * 100}%`,
      };
    };

    const clientToNorm = (clientX: number, clientY: number): { x: number; y: number } => {
      const el = containerRef.current;
      if (!el) return { x: 0.5, y: 0.5 };
      const rect = el.getBoundingClientRect();
      const clipX = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      const clipY = 1 - ((clientY - rect.top) / Math.max(1, rect.height)) * 2;
      const modelAspect = (model.width || 864) / Math.max(1, model.height || 1152);
      const viewAspect = rect.width / Math.max(1, rect.height);
      let sx = 0.94;
      let sy = 0.94;
      if (viewAspect > modelAspect) sx *= modelAspect / viewAspect;
      else sy *= viewAspect / modelAspect;

      const cam = cameraRef.current;
      const nx = ((clipX - cam.panX) / Math.max(0.01, sx * cam.zoom) + 1) * 0.5;
      const ny = (-(clipY - cam.panY) / Math.max(0.01, sy * cam.zoom) + 1) * 0.5;
      return {
        x: Math.max(0.03, Math.min(0.97, nx)),
        y: Math.max(0.03, Math.min(0.97, ny)),
      };
    };

    const updatePointerLook = (clientX: number, clientY: number) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((clientY - rect.top) / rect.height) * 2 - 1;
      pointerRef.current = {
        active: true,
        nx: Math.max(-1.8, Math.min(1.8, nx * 1.25)),
        ny: Math.max(-1.8, Math.min(1.8, ny * 1.25)),
        lastMovedAt: performance.now(),
      };
    };

    const handlePointerDown = (e: React.PointerEvent) => {
      if (draggingPin) return;
      if (desktopMode && e.button === 0 && desktopMoveRef.current) {
        desktopDragRef.current = { active: true, lastScreenX: e.screenX, lastScreenY: e.screenY };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        return;
      }
      // Hold left / middle / right mouse button to freely drag-pan the canvas;
      // quick click without moving still triggers the cute elastic bounce hop!
      if (e.button === 0 || e.button === 1 || e.button === 2) {
        dragRef.current = {
          mode: 'pan',
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
          origPanX: targetCameraRef.current.panX,
          origPanY: targetCameraRef.current.panY,
        };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }
    };

    const handlePointerMove = (e: React.PointerEvent) => {
      if (desktopDragRef.current.active && desktopMoveRef.current) {
        const dx = e.screenX - desktopDragRef.current.lastScreenX;
        const dy = e.screenY - desktopDragRef.current.lastScreenY;
        if (dx !== 0 || dy !== 0) {
          desktopDragRef.current.lastScreenX = e.screenX;
          desktopDragRef.current.lastScreenY = e.screenY;
          desktopMoveRef.current(dx, dy);
        }
        return;
      }
      if (draggingPin && settings.editLandmarks) {
        const pt = clientToNorm(e.clientX, e.clientY);
        const next: AvatarLandmarks = { ...model.landmarks };
        if (draggingPin === 'eyeR') {
          next.eyeR = { ...next.eyeR, x: pt.x, y: pt.y };
          next.browR = { ...next.browR, x: pt.x, y: Math.max(0.05, pt.y - 0.05) };
        } else if (draggingPin === 'eyeL') {
          next.eyeL = { ...next.eyeL, x: pt.x, y: pt.y };
          next.browL = { ...next.browL, x: pt.x, y: Math.max(0.05, pt.y - 0.05) };
        } else if (draggingPin === 'mouth') {
          next.mouth = { ...next.mouth, x: pt.x, y: pt.y };
        } else if (draggingPin === 'bustCenter') {
          next.bustCenter = { ...next.bustCenter, x: pt.x, y: pt.y };
        } else {
          next[draggingPin] = { x: pt.x, y: pt.y };
        }
        onLandmarksChange(next);
        return;
      }

      const ds = dragRef.current;
      if (ds.mode === 'pan') {
        const el = containerRef.current;
        if (!el) return;
        const pxDist = Math.hypot(e.clientX - ds.startX, e.clientY - ds.startY);
        if (!ds.moved && pxDist < 4) return;
        ds.moved = true;
        const rect = el.getBoundingClientRect();
        const dx = ((e.clientX - ds.startX) / Math.max(1, rect.width)) * 2;
        const dy = -((e.clientY - ds.startY) / Math.max(1, rect.height)) * 2;
        const maxPan = Math.max(2.2, targetCameraRef.current.zoom * 1.45);
        targetCameraRef.current = {
          ...targetCameraRef.current,
          panX: Math.max(-maxPan, Math.min(maxPan, ds.origPanX + dx)),
          panY: Math.max(-maxPan, Math.min(maxPan, ds.origPanY + dy)),
        };
        return;
      }

      if (settings.trackingMode === 'cursor' && !settings.editLandmarks) {
        updatePointerLook(e.clientX, e.clientY);
      }
    };

    const handlePointerUp = (e: React.PointerEvent) => {
      if (desktopDragRef.current.active) {
        desktopDragRef.current.active = false;
        if ((e.currentTarget as HTMLElement).hasPointerCapture?.(e.pointerId)) {
          (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
        }
        return;
      }
      if (draggingPin) {
        setDraggingPin(null);
        return;
      }
      const ds = dragRef.current;
      if (ds.mode === 'pan' && !ds.moved && e.button === 0 && !settings.editLandmarks) {
        physicsRef.current.triggerBounce(1.0);
      }
      dragRef.current.mode = 'none';
      if ((e.currentTarget as HTMLElement).hasPointerCapture?.(e.pointerId)) {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      }
    };

    const handlePointerLeave = () => {
      if (dragRef.current.mode === 'none') {
        pointerRef.current = { active: false, nx: 0, ny: 0, lastMovedAt: 0 };
      }
    };

    const bgClass = overlayMode
      ? settings.background === 'chroma'
        ? 'bg-stage-chroma'
        : 'bg-transparent'
      : settings.background === 'chroma'
      ? 'bg-stage-chroma'
      : settings.background === 'transparent'
      ? 'bg-stage-transparent'
      : settings.background === 'dark'
      ? 'bg-stage-dark'
      : 'bg-stage-studio';

    const getPinCoord = (key: LandmarkPinKey) => {
      const lm = model.landmarks;
      if (key === 'eyeR') return { x: lm.eyeR.x, y: lm.eyeR.y };
      if (key === 'eyeL') return { x: lm.eyeL.x, y: lm.eyeL.y };
      if (key === 'mouth') return { x: lm.mouth.x, y: lm.mouth.y };
      if (key === 'bustCenter') return { x: lm.bustCenter.x, y: lm.bustCenter.y };
      return lm[key];
    };

    return (
      <div
        ref={containerRef}
        className={`relative w-full h-full overflow-hidden select-none transition-colors duration-200 ${bgClass}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onContextMenu={(e) => e.preventDefault()}
      >
        <canvas ref={canvasRef} className="w-full h-full block cursor-grab active:cursor-grabbing" />

        {webglError && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-6">
            <div className="max-w-md rounded-2xl border border-orange-500/40 bg-white p-5 text-center shadow-xl">
              <p className="text-orange-600 font-semibold mb-1">
                {tr('WebGL2 渲染器初始化失败', 'WebGL2 Renderer Failed to Initialize')}
              </p>
              <p className="text-xs text-slate-600">{webglError}</p>
            </div>
          </div>
        )}

        {settings.editLandmarks && (
          <div className="absolute inset-0 pointer-events-none z-30">
            {/* Rotation Deformer Anatomical Axis Lines */}
            {(() => {
              const neckP = normToStagePercent(model.landmarks.neckPivot.x, model.landmarks.neckPivot.y);
              const headP = normToStagePercent(model.landmarks.headPivot.x, model.landmarks.headPivot.y);
              const centerP = normToStagePercent(model.landmarks.headCenter.x, model.landmarks.headCenter.y);
              const hairRP = normToStagePercent(model.landmarks.hairRootR.x, model.landmarks.hairRootR.y);
              const hairLP = normToStagePercent(model.landmarks.hairRootL.x, model.landmarks.hairRootL.y);
              return (
                <svg className="absolute inset-0 w-full h-full pointer-events-none">
                  <line x1={neckP.left} y1={neckP.top} x2={headP.left} y2={headP.top} stroke="#f97316" strokeWidth="2" strokeDasharray="4 3" />
                  <line x1={headP.left} y1={headP.top} x2={centerP.left} y2={centerP.top} stroke="#0ea5e9" strokeWidth="2" strokeDasharray="4 3" />
                  <line x1={centerP.left} y1={centerP.top} x2={hairRP.left} y2={hairRP.top} stroke="#6366f1" strokeWidth="1.5" strokeDasharray="3 3" opacity="0.7" />
                  <line x1={centerP.left} y1={centerP.top} x2={hairLP.left} y2={hairLP.top} stroke="#6366f1" strokeWidth="1.5" strokeDasharray="3 3" opacity="0.7" />
                </svg>
              );
            })()}
            <div className="absolute top-6 left-1/2 -translate-x-1/2 rounded-full border border-orange-500/35 bg-zinc-950/90 px-4 py-1.5 text-xs font-medium text-orange-100 shadow-lg backdrop-blur-md">
              {tr(
                '锚点校准模式：拖拽控制点微调头颈、双眼、鼻尖、嘴部、双耳与发根支点',
                'Landmark Calibration: Drag control pins to adjust head, neck, eyes, mouth, ears & hair pivots'
              )}
            </div>
            {LANDMARK_PINS.map((pin) => {
              const pt = getPinCoord(pin.key);
              const pos = normToStagePercent(pt.x, pt.y);
              const isActive = draggingPin === pin.key;
              return (
                <div
                  key={pin.key}
                  style={{ left: pos.left, top: pos.top }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setDraggingPin(pin.key);
                  }}
                  className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 group cursor-move"
                >
                  <div
                    className={`w-3.5 h-3.5 rounded-full border-2 border-white shadow-md transition-transform ${
                      isActive ? 'scale-135' : 'group-hover:scale-125'
                    }`}
                    style={{ backgroundColor: pin.color }}
                  />
                  <span className="absolute left-1/2 top-4 -translate-x-1/2 whitespace-nowrap rounded bg-slate-900/90 px-1.5 py-0.5 text-[10px] font-medium text-white shadow">
                    {isEn ? pin.labelEn : pin.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
);
