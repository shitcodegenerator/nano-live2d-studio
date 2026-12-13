import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowsLeftRight,
  ArrowSquareOut,
  BoundingBox,
  Camera,
  Copy,
  Crosshair,
  Cursor,
  Desktop,
  DownloadSimple,
  FileCode,
  FolderOpen,
  Globe,
  GridFour,
  Key,
  LockSimple,
  LockSimpleOpen,
  Microphone,
  Moon,
  PictureInPicture,
  Plus,
  Scissors,
  SidebarSimple,
  SlidersHorizontal,
  Smiley,
  Sparkle,
  SpinnerGap,
  Stack,
  Sun,
  Swap,
  UploadSimple,
  VideoCamera,
  Waveform,
  X,
} from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type {
  AvatarLandmarks,
  AvatarModel,
  BlinkRate,
  ExpressionId,
  HistoryRecordMeta,
  MocapSettings,
  MocapTelemetry,
  MotionId,
  PhysicsOutputs,
  RigParams,
  RigPart,
  StageBackground,
  TrackingMode,
  ViewerSettings,
} from './types/rig';
import {
  DEFAULT_RIG_PARAMS,
  EXPRESSION_PRESETS,
  MOTION_PRESETS,
} from './engine/presets';
import {
  Live2DStage,
  type Live2DStageHandle,
  type PresenterPiPBackground,
} from './components/Live2DStage';
import { MocapPod } from './components/MocapPod';
import { RightInspector, type ToggleableSettingKey } from './components/RightInspector';
import { CreatorModal } from './components/CreatorModal';
import { ApiSettingsModal } from './components/ApiSettingsModal';
import { HistoryDrawer } from './components/HistoryDrawer';
import {
  HairAdjustPopover,
  type HairKeyformMode,
  type PartTransformPatch,
} from './components/HairAdjustPopover';
import { MediaPipeFaceTracker } from './mocap/faceTracker';
import { AudioLipSyncAnalyzer } from './mocap/audioLipSync';
import { checkApiHealth, regeneratePartApi } from './services/api';
import {
  deleteHistoryModel,
  getActiveModelId,
  listHistoryMeta,
  loadHistoryModel,
  saveHistoryModel,
  setActiveModelId,
} from './services/historyStorage';
import { exportLayeredPsd, exportRigBundleZip, importAvatarFile } from './utils/rigArchive';
import { postProcessDecomposedParts } from './engine/partPostProcessor';
import { EXPR_LABELS, MOTION_LABELS, useI18n } from './i18n';

interface NanoDesktopBridge {
  isDesktop: boolean;
  platform?: string;
  shortcutLabel?: string;
  swapShortcutLabel?: string;
  moveWindowBy: (dx: number, dy: number) => void;
  resizeWindowBy: (factor: number) => void;
  swapScreenSide?: () => void;
  setClickThrough: (locked: boolean) => void;
  closeWindow: () => void;
  onGlobalCursor: (cb: (pt: { nx: number; ny: number }) => void) => () => void;
  onClickThroughChanged: (cb: (locked: boolean) => void) => () => void;
}

const HIDDEN_PRESETS_KEY = 'nano_live2d_hidden_presets_v1';
const HAIR_ADJUST_KEY = 'nano_live2d_hair_adjust_v1';

const PHYSICS_PARAM_KEYS = new Set<keyof RigParams>([
  'physicsStrength',
  'hairStiffness',
  'airDamping',
  'eyeJellyStrength',
  'wind',
]);

type SavedHairAdjustMap = Record<string, Record<string, PartTransformPatch>>;

function loadHiddenPresetIds(): string[] {
  try {
    const raw = localStorage.getItem(HIDDEN_PRESETS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveHiddenPresetIds(ids: string[]): void {
  try {
    localStorage.setItem(HIDDEN_PRESETS_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage quota errors
  }
}

function loadHairAdjustMap(): SavedHairAdjustMap {
  try {
    const raw = localStorage.getItem(HAIR_ADJUST_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveHairAdjustMap(map: SavedHairAdjustMap): void {
  try {
    localStorage.setItem(HAIR_ADJUST_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function applySavedHairAdjustments(m: AvatarModel): AvatarModel {
  const saved = loadHairAdjustMap()[m.id];
  if (!saved) return m;
  return {
    ...m,
    parts: m.parts.map((p) => {
      const patch = saved[p.id];
      if (!patch) return p;
      return {
        ...p,
        offsetX: patch.offsetX ?? p.offsetX ?? 0,
        offsetY: patch.offsetY ?? p.offsetY ?? 0,
        scale: patch.scale ?? p.scale ?? 1,
        keyformOffsets: patch.keyformOffsets ?? p.keyformOffsets,
      };
    }),
  };
}

declare global {
  interface Window {
    nanoDesktop?: NanoDesktopBridge;
  }
}

const BG_ORDER: Array<{ id: StageBackground; label: string; labelEn: string }> = [
  { id: 'studio', label: '浅灰棚', labelEn: 'Light' },
  { id: 'dark', label: '暗夜棚', labelEn: 'Dark' },
  { id: 'transparent', label: '透明', labelEn: 'Alpha' },
  { id: 'chroma', label: '绿幕', labelEn: 'Chroma' },
];

const EMPTY_MODEL: AvatarModel = {
  id: 'loading',
  name: '正在加载 Re7 角色...',
  version: '2.0.0',
  sourceImageUrl: '',
  width: 864,
  height: 1152,
  parts: [],
  landmarks: {
    headPivot: { x: 0.5, y: 0.45 },
    neckPivot: { x: 0.5, y: 0.51 },
    headCenter: { x: 0.5, y: 0.31 },
    faceRadius: { rx: 0.16, ry: 0.17 },
    eyeR: { x: 0.43, y: 0.31, w: 0.08, h: 0.05 },
    eyeL: { x: 0.57, y: 0.31, w: 0.08, h: 0.05 },
    nose: { x: 0.5, y: 0.35 },
    mouth: { x: 0.5, y: 0.39, w: 0.05, h: 0.025 },
    browR: { x: 0.43, y: 0.27, w: 0.07 },
    browL: { x: 0.57, y: 0.27, w: 0.07 },
    earR: { x: 0.35, y: 0.33 },
    earL: { x: 0.65, y: 0.33 },
    cheekR: { x: 0.4, y: 0.35 },
    cheekL: { x: 0.6, y: 0.35 },
    bustCenter: { x: 0.5, y: 0.68, w: 0.3, h: 0.2 },
    hairRootR: { x: 0.28, y: 0.18 },
    hairRootL: { x: 0.72, y: 0.18 },
    bangsRoot: { x: 0.5, y: 0.14 },
  },
  createdWith: 'preset',
  createdAt: Date.now(),
};

export default function App() {
  const { locale, isEn, toggleLocale, tr } = useI18n();
  const prefersReduced = useReducedMotion();
  const [builtInPresets, setBuiltInPresets] = useState<AvatarModel[]>([]);
  const [hiddenPresetIds, setHiddenPresetIds] = useState<string[]>(() => loadHiddenPresetIds());
  const [model, setModel] = useState<AvatarModel>(EMPTY_MODEL);
  const [modelLoading, setModelLoading] = useState(true);
  const [noModelAvailable, setNoModelAvailable] = useState(false);

  const [params, setParams] = useState<RigParams>({ ...DEFAULT_RIG_PARAMS });
  const [dynamicZIds, setDynamicZIds] = useState<string[]>([]);
  const [audioFileName, setAudioFileName] = useState<string | null>(null);
  const [audioFilePlaying, setAudioFilePlaying] = useState(false);
  const [activeExpression, setActiveExpression] = useState<ExpressionId>('normal');
  const [activeMotion, setActiveMotion] = useState<{ id: MotionId; startedAt: number } | null>(null);
  const [highlightedPartId, setHighlightedPartId] = useState<string | null>(null);
  const [fps, setFps] = useState(60);
  const [zoom, setZoom] = useState(1.0);

  // Studio spatial controls
  const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const isOverlayRoute = searchParams?.get('overlay') === '1';
  const isDesktopRoute = searchParams?.get('desktop') === '1' || Boolean(typeof window !== 'undefined' && window.nanoDesktop?.isDesktop);
  const isLocalHost =
    typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
  const overlayBgParam = searchParams?.get('bg') || null;

  const [hairAdjustOpen, setHairAdjustOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [mocapPodOpen, setMocapPodOpen] = useState(false);
  const [ioMenuOpen, setIoMenuOpen] = useState(false);
  const [pipMenuOpen, setPipMenuOpen] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  const [pipBg, setPipBg] = useState<PresenterPiPBackground>('dark');
  const [desktopRunning, setDesktopRunning] = useState(false);
  const [desktopClickThrough, setDesktopClickThrough] = useState(false);
  const [desktopViewportW, setDesktopViewportW] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 410
  );
  const [remoteSyncActive, setRemoteSyncActive] = useState(false);
  const [overlayClientCount, setOverlayClientCount] = useState(0);

  const [settings, setSettings] = useState<ViewerSettings>({
    trackingMode: 'cursor',
    autoBlink: true,
    blinkRate: 'normal',
    autoBreath: true,
    physicsEnabled: true,
    glueEnabled: true,
    clippingMasksEnabled: true,
    dynamicDrawOrder: true,
    bangsShadow: true,
    eyeThroughBangs: true,
    showMesh: false,
    showDeformers: false,
    explodedView: false,
    soloPartId: null,
    editLandmarks: false,
    background: overlayBgParam === 'chroma' ? 'chroma' : overlayBgParam === 'transparent' ? 'transparent' : 'studio',
    darkUi: false,
  });

  const [mocapSettings, setMocapSettings] = useState<MocapSettings>({
    mirror: true,
    privacyMode: false,
    showLandmarks: true,
    audioLipSync: false,
    smoothing: 0.35,
    headGain: 1.15,
    expressionGain: 1.15,
  });

  const [telemetry, setTelemetry] = useState<MocapTelemetry>({
    active: false,
    loading: false,
    fps: 0,
    faceDetected: false,
    confidence: 0,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    jawOpen: 0,
    eyeBlinkL: 0,
    eyeBlinkR: 0,
    audioLevel: 0,
  });

  const [creatorOpen, setCreatorOpen] = useState(false);
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRecords, setHistoryRecords] = useState<HistoryRecordMeta[]>([]);
  const [hasServerKey, setHasServerKey] = useState(false);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const stageRef = useRef<Live2DStageHandle>(null);
  const liveFrameRef = useRef<((p: RigParams, phys: PhysicsOutputs) => void) | null>(null);
  const audioBarsRef = useRef<((bars: number[], vowel: string, level: number) => void) | null>(null);
  const remoteParamsRef = useRef<RigParams | null>(null);
  const remoteWatchdogRef = useRef<number | null>(null);
  const overlayClientCountRef = useRef<number>(0);
  const desktopRunningRef = useRef<boolean>(false);
  const lastSyncPushAtRef = useRef<number>(0);
  const syncPushInFlightRef = useRef<boolean>(false);
  const continuousStreamActiveRef = useRef<boolean>(false);
  const builtInPresetsRef = useRef<AvatarModel[]>([]);
  builtInPresetsRef.current = builtInPresets;
  desktopRunningRef.current = desktopRunning;
  overlayClientCountRef.current = overlayClientCount;
  const isContinuousStreamActive =
    settings.trackingMode === 'webcam' ||
    settings.trackingMode === 'demo' ||
    settings.trackingMode === 'manual' ||
    mocapSettings.audioLipSync ||
    audioFilePlaying;
  continuousStreamActiveRef.current = isContinuousStreamActive;
  const globalCursorRef = useRef<{ nx: number; ny: number } | null>(null);
  const syncChannelRef = useRef<BroadcastChannel | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const faceTrackerRef = useRef(new MediaPipeFaceTracker());
  const audioAnalyzerRef = useRef(new AudioLipSyncAnalyzer());
  const importInputRef = useRef<HTMLInputElement>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const refreshHealth = useCallback(async () => {
    try {
      const h = await checkApiHealth();
      setHasServerKey(h.hasServerKey);
      setHasApiKey(h.hasKey);
    } catch {
      // offline mode still works for preset + mocap
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    const list = await listHistoryMeta();
    setHistoryRecords(list);
  }, []);

  // Subscribe to Electron transparent desktop global cursor & click-through shortcut state
  useEffect(() => {
    const bridge = window.nanoDesktop;
    if (!bridge?.isDesktop) return;
    const offCursor = bridge.onGlobalCursor((pt) => {
      globalCursorRef.current = pt;
    });
    const hotkey = bridge.shortcutLabel || '⌘⇧L';
    const offLock = bridge.onClickThroughChanged((locked) => {
      setDesktopClickThrough(locked);
      showToast(
        locked
          ? tr(`已开启鼠标穿透（按 ${hotkey} 解锁拖动）`, `Click-through locked (press ${hotkey} to unlock)`)
          : tr('已解锁拖动与缩放', 'Drag & resize unlocked')
      );
    });
    return () => {
      offCursor();
      offLock();
    };
  }, [showToast]);

  // Track desktop pet window width so hover micro-toolbar scales smoothly when shrunk down to 220-260px
  useEffect(() => {
    if (!isDesktopRoute) return;
    const onResize = () => setDesktopViewportW(window.innerWidth);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isDesktopRoute]);

  // Poll local Electron desktop companion running state when opening 主播浮窗 menu (local server only)
  useEffect(() => {
    if (!pipMenuOpen || isOverlayRoute || !isLocalHost) return;
    fetch('/api/desktop/status')
      .then((r) => r.json())
      .then((d) => setDesktopRunning(Boolean(d?.running)))
      .catch(() => {});
  }, [pipMenuOpen, isOverlayRoute, isLocalHost]);

  // Make document transparent in ?overlay=1 mode & enable SINGLE-CAM cross-process live sync
  // (BroadcastChannel for same-browser tabs + Server-Sent Events /api/sync/stream for Windows/macOS Electron Desktop Pet & OBS!)
  useEffect(() => {
    if (isOverlayRoute) {
      document.documentElement.style.background = 'transparent';
      document.body.style.background = 'transparent';
    }

    const ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('nano_live2d_studio_sync') : null;
    syncChannelRef.current = ch;

    const applyExpressionLocal = (id: ExpressionId) => {
      setActiveExpression(id);
      const preset = EXPRESSION_PRESETS.find((e) => e.id === id);
      if (!preset) return;
      setParams((prev) => ({
        ...prev,
        angleX: 0,
        angleY: 0,
        angleZ: 0,
        eyeBallX: 0,
        eyeBallY: 0,
        ...preset.overrides,
      }));
    };

    const applyIncomingMessage = (msg: any) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'params' && msg.params) {
        // Only follow studio continuous stream when desktop pet isn't running its own standalone local webcam/mic
        if (!faceTrackerRef.current.isRunning() && !audioAnalyzerRef.current.isRunning()) {
          remoteParamsRef.current = msg.params;
          setRemoteSyncActive(true);
          if (remoteWatchdogRef.current !== null) {
            window.clearTimeout(remoteWatchdogRef.current);
          }
          remoteWatchdogRef.current = window.setTimeout(() => {
            remoteParamsRef.current = null;
            setRemoteSyncActive(false);
          }, 700);
        }
      } else if (msg.type === 'params_stop') {
        remoteParamsRef.current = null;
        setRemoteSyncActive(false);
        if (remoteWatchdogRef.current !== null) {
          window.clearTimeout(remoteWatchdogRef.current);
          remoteWatchdogRef.current = null;
        }
      } else if (msg.type === 'expression' && typeof msg.id === 'string') {
        applyExpressionLocal(msg.id as ExpressionId);
      } else if (msg.type === 'motion' && typeof msg.id === 'string') {
        setActiveMotion({ id: msg.id as MotionId, startedAt: performance.now() });
      } else if ((msg.type === 'model' || msg.type === 'model_id') && (typeof msg.modelId === 'string' || typeof msg.id === 'string')) {
        const targetId = msg.modelId || msg.id;
        if (msg.customModel && msg.customModel.parts) {
          setModel(applySavedHairAdjustments(msg.customModel));
          setNoModelAvailable(false);
          return;
        }
        const matched = builtInPresetsRef.current.find((p) => p.id === targetId);
        if (matched) {
          setModel(applySavedHairAdjustments(matched));
          setNoModelAvailable(false);
        } else {
          void loadHistoryModel(targetId).then((loaded) => {
            if (loaded) {
              setModel(applySavedHairAdjustments(loaded));
              setNoModelAvailable(false);
            }
          });
        }
      } else if (msg.type === 'hair_adjust' && msg.patches && typeof msg.patches === 'object') {
        const patches = msg.patches as Record<string, PartTransformPatch>;
        setModel((curr) => {
          if (msg.modelId && curr.id !== msg.modelId) return curr;
          return {
            ...curr,
            parts: curr.parts.map((p) => {
              const pt = patches[p.id];
              return {
                ...p,
                offsetX: pt?.offsetX ?? 0,
                offsetY: pt?.offsetY ?? 0,
                scale: pt?.scale ?? 1,
                keyformOffsets: pt?.keyformOffsets,
              };
            }),
          };
        });
      } else if (msg.type === 'engine_flags' && msg.flags && typeof msg.flags === 'object') {
        setSettings((s) => ({
          ...s,
          ...(typeof msg.flags.glueEnabled === 'boolean' ? { glueEnabled: msg.flags.glueEnabled } : {}),
          ...(typeof msg.flags.dynamicDrawOrder === 'boolean' ? { dynamicDrawOrder: msg.flags.dynamicDrawOrder } : {}),
          ...(typeof msg.flags.clippingMasksEnabled === 'boolean'
            ? { clippingMasksEnabled: msg.flags.clippingMasksEnabled }
            : {}),
        }));
      }
    };

    if (ch) {
      ch.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg || typeof msg !== 'object') return;
        if (isOverlayRoute) {
          applyIncomingMessage(msg);
        } else if (msg.from === 'overlay') {
          applyIncomingMessage(msg);
        }
      };
    }

    // Cross-process SSE live sync (local server only: connects browser Studio <-> Electron Desktop Pet & OBS!)
    // On public cloud deployments (e.g. Cloudflare Workers), same-browser BroadcastChannel still syncs tabs seamlessly!
    let es: EventSource | null = null;
    if (isLocalHost && typeof EventSource !== 'undefined') {
      try {
        es = new EventSource(`/api/sync/stream?role=${isOverlayRoute ? 'overlay' : 'master'}`);
        es.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (!isOverlayRoute && msg?.type === 'overlay_count') {
              setOverlayClientCount(Number(msg.count) || 0);
            } else {
              applyIncomingMessage(msg);
            }
          } catch {
            // ignore non-JSON keepalive
          }
        };
      } catch {
        // offline standalone packaged desktop mode (no /api/sync/stream) -> falls back seamlessly!
      }
    }

    return () => {
      if (remoteWatchdogRef.current !== null) {
        window.clearTimeout(remoteWatchdogRef.current);
        remoteWatchdogRef.current = null;
      }
      ch?.close();
      syncChannelRef.current = null;
      es?.close();
    };
  }, [isOverlayRoute, isLocalHost]);

  const pushSyncToServer = useCallback(
    (payload: Record<string, unknown>) => {
      if (!isLocalHost) return;
      fetch('/api/sync/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    },
    [isLocalHost]
  );

  // Notify overlays immediately when continuous mocap/demo/manual streaming stops
  // so Desktop Pet runs at pure native 60 FPS with zero idle network traffic!
  useEffect(() => {
    if (isOverlayRoute) return;
    if (!isContinuousStreamActive && (overlayClientCount > 0 || desktopRunning)) {
      syncChannelRef.current?.postMessage({ type: 'params_stop' });
      pushSyncToServer({ type: 'params_stop' });
    }
  }, [isOverlayRoute, isContinuousStreamActive, overlayClientCount, desktopRunning, pushSyncToServer]);

  // Broadcast active model & hair adjustments to same-browser tabs AND cross-process Desktop Pet / OBS!
  useEffect(() => {
    if (isOverlayRoute || model.id === 'loading' || noModelAvailable) return;
    const isBuiltIn = builtInPresets.some((p) => p.id === model.id);
    syncChannelRef.current?.postMessage({ type: 'model', modelId: model.id, customModel: isBuiltIn ? null : model });
    pushSyncToServer({ type: 'model', modelId: model.id, customModel: isBuiltIn ? null : model });

    const hairPatches: Record<string, PartTransformPatch> = {};
    for (const p of model.parts) {
      if (
        (p.offsetX ?? 0) !== 0 ||
        (p.offsetY ?? 0) !== 0 ||
        (p.scale ?? 1) !== 1 ||
        (p.keyformOffsets && Object.keys(p.keyformOffsets).length > 0)
      ) {
        hairPatches[p.id] = {
          offsetX: p.offsetX ?? 0,
          offsetY: p.offsetY ?? 0,
          scale: p.scale ?? 1,
          keyformOffsets: p.keyformOffsets,
        };
      }
    }
    if (Object.keys(hairPatches).length > 0) {
      pushSyncToServer({ type: 'hair_adjust', modelId: model.id, patches: hairPatches });
    }
  }, [isOverlayRoute, model.id, noModelAvailable, overlayClientCount, builtInPresets, pushSyncToServer]);

  // Load built-in presets + restore active model (respecting user-hidden default presets)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const urls = ['/presets/paladin-knight/rig.json', '/presets/re7-pro/rig.json', '/presets/re7-girl/rig.json'];
        const loadedList: AvatarModel[] = [];
        for (const url of urls) {
          try {
            const res = await fetch(url);
            if (res.ok) loadedList.push(await res.json());
          } catch {
            // ignore optional preset error
          }
        }
        if (cancelled) return;
        setBuiltInPresets(loadedList);

        const hiddenIds = new Set(loadHiddenPresetIds());
        const visibleBuiltIns = loadedList.filter((p) => !hiddenIds.has(p.id));
        const savedId = getActiveModelId();

        if (savedId) {
          const matchedBuiltIn = visibleBuiltIns.find((p) => p.id === savedId);
          if (matchedBuiltIn) {
            setModel(applySavedHairAdjustments(matchedBuiltIn));
            setNoModelAvailable(false);
            setModelLoading(false);
            return;
          }
          const custom = await loadHistoryModel(savedId);
          if (!cancelled && custom) {
            setModel(applySavedHairAdjustments(custom));
            setNoModelAvailable(false);
            setModelLoading(false);
            return;
          }
        }

        if (visibleBuiltIns[0]) {
          setModel(applySavedHairAdjustments(visibleBuiltIns[0]));
          setNoModelAvailable(false);
        } else {
          const records = await listHistoryMeta();
          if (!cancelled && records[0]) {
            const custom = await loadHistoryModel(records[0].id);
            if (custom) {
              setModel(applySavedHairAdjustments(custom));
              setNoModelAvailable(false);
              setModelLoading(false);
              return;
            }
          }
          if (!cancelled) {
            if (isOverlayRoute && loadedList[0]) {
              setModel(applySavedHairAdjustments(loadedList[0]));
            } else {
              setNoModelAvailable(true);
            }
          }
        }
      } catch (err) {
        console.error('Failed to load preset rig.json:', err);
      } finally {
        if (!cancelled) setModelLoading(false);
      }
    })();

    refreshHealth();
    refreshHistory();

    return () => {
      cancelled = true;
      faceTrackerRef.current.stop();
      audioAnalyzerRef.current.stop();
    };
  }, [refreshHealth, refreshHistory, isOverlayRoute]);

  const handleToggleWebcam = useCallback(async () => {
    const tracker = faceTrackerRef.current;
    if (tracker.isRunning()) {
      tracker.stop();
      setTelemetry((t) => ({ ...t, active: false, loading: false, faceDetected: false, error: undefined }));
      setSettings((s) => (s.trackingMode === 'webcam' ? { ...s, trackingMode: 'cursor' } : s));
      showToast(tr('已关闭摄像头面捕', 'Webcam face tracking stopped'));
      return;
    }

    if (!videoRef.current) return;
    if (!isOverlayRoute) {
      setMocapPodOpen(true);
    } else {
      remoteParamsRef.current = null;
      setRemoteSyncActive(false);
    }
    setTelemetry((t) => ({ ...t, loading: true, error: undefined }));
    try {
      await tracker.start(videoRef.current);
      setSettings((s) => ({ ...s, trackingMode: 'webcam' }));
      setTelemetry((t) => ({ ...t, active: true, loading: false, error: undefined }));
      showToast(tr('本地 MediaPipe 52-ARKit 面捕已开启', 'Local MediaPipe 52-ARKit tracking active'));
    } catch (err: any) {
      const rawMsg = err?.message || '摄像头开启失败，请检查系统摄像头权限';
      const friendlyMsg =
        isOverlayRoute && /in use|busy|NotReadableError/i.test(rawMsg)
          ? tr('摄像头已被主网页占用（桌宠已自动同步主站面捕，无需重复开启）', 'Camera in use by Studio (Desktop Pet auto-syncs from Studio)')
          : rawMsg;
      setTelemetry((t) => ({
        ...t,
        active: false,
        loading: false,
        error: friendlyMsg,
      }));
      showToast(friendlyMsg);
    }
  }, [isOverlayRoute, showToast, tr]);

  const handleToggleAudio = useCallback(async () => {
    const audio = audioAnalyzerRef.current;
    if (audio.isMicRunning()) {
      audio.stopMic();
      setMocapSettings((m) => ({ ...m, audioLipSync: false }));
      showToast(tr('已关闭麦克风音捕', 'Microphone lip-sync stopped'));
      return;
    }
    try {
      await audio.start();
      setMocapSettings((m) => ({ ...m, audioLipSync: true }));
      showToast(tr('麦克风 5 元音实时音捕已开启', 'Real-time 5-vowel microphone lip-sync active'));
    } catch (err: any) {
      showToast(err?.message || '无法开启麦克风');
    }
  }, [showToast, tr]);

  useEffect(() => {
    const audio = audioAnalyzerRef.current;
    audio.setFileStateListener((playing, name) => {
      setAudioFilePlaying(playing);
      setAudioFileName(name);
    });
    return () => {
      audio.setFileStateListener(null);
    };
  }, []);

  const handleLoadAudioFile = useCallback(
    async (file: File) => {
      try {
        await audioAnalyzerRef.current.loadAudioFile(file);
        showToast(tr(`正在播放音频对口型：${file.name}`, `Audio lip-sync playing: ${file.name}`));
      } catch (err: any) {
        showToast(err?.message || tr('音频文件加载失败', 'Failed to load audio file'));
      }
    },
    [showToast, tr]
  );

  const handleToggleAudioFilePlay = useCallback(async () => {
    try {
      await audioAnalyzerRef.current.toggleFilePlayback();
    } catch (err: any) {
      showToast(err?.message || tr('音频播放失败', 'Audio playback failed'));
    }
  }, [showToast, tr]);

  const handleStopAudioFile = useCallback(() => {
    audioAnalyzerRef.current.stopFile();
    showToast(tr('已停止音频对口型', 'Stopped audio file lip-sync'));
  }, [showToast, tr]);

  const handleModeChange = useCallback(
    (nextMode: TrackingMode) => {
      setSettings((s) => ({ ...s, trackingMode: nextMode }));
      if (nextMode === 'webcam') {
        setMocapPodOpen(true);
        if (!faceTrackerRef.current.isRunning()) {
          void handleToggleWebcam();
        }
      }
    },
    [handleToggleWebcam]
  );

  const handleParamChange = useCallback(<K extends keyof RigParams>(key: K, value: RigParams[K]) => {
    setParams((prev) => ({ ...prev, [key]: value }));
    if (!PHYSICS_PARAM_KEYS.has(key)) {
      setSettings((s) => (s.trackingMode === 'cursor' || s.trackingMode === 'demo' ? { ...s, trackingMode: 'manual' } : s));
    }
  }, []);

  const handleBatchParamsChange = useCallback((patch: Partial<RigParams>) => {
    setParams((prev) => ({ ...prev, ...patch }));
    const keys = Object.keys(patch) as Array<keyof RigParams>;
    const touchesPose = keys.some((k) => !PHYSICS_PARAM_KEYS.has(k));
    if (touchesPose) {
      setSettings((s) => (s.trackingMode === 'cursor' || s.trackingMode === 'demo' ? { ...s, trackingMode: 'manual' } : s));
    }
  }, []);

  const handleToggleEngineSetting = useCallback(
    (key: ToggleableSettingKey) => {
      setSettings((s) => {
        const nextVal = !s[key];
        const next = { ...s, [key]: nextVal };
        if (key === 'glueEnabled' || key === 'dynamicDrawOrder' || key === 'clippingMasksEnabled') {
          const flags = {
            glueEnabled: next.glueEnabled,
            dynamicDrawOrder: next.dynamicDrawOrder,
            clippingMasksEnabled: next.clippingMasksEnabled,
          };
          syncChannelRef.current?.postMessage({ type: 'engine_flags', flags });
          pushSyncToServer({ type: 'engine_flags', flags });
        }
        return next;
      });
    },
    [pushSyncToServer]
  );

  const handleSelectKeyformPose = useCallback((slot: HairKeyformMode) => {
    setSettings((s) => ({ ...s, trackingMode: 'manual' }));
    const poseMap: Record<HairKeyformMode, { angleX: number; angleY: number }> = {
      center: { angleX: 0, angleY: 0 },
      left: { angleX: -30, angleY: 0 },
      right: { angleX: 30, angleY: 0 },
      up: { angleX: 0, angleY: 30 },
      down: { angleX: 0, angleY: -30 },
    };
    const pose = poseMap[slot];
    setParams((prev) => ({
      ...prev,
      angleX: pose.angleX,
      angleY: pose.angleY,
      bodyAngleX: Number((pose.angleX * 0.25).toFixed(1)),
      bodyAngleY: Number((pose.angleY * 0.18).toFixed(1)),
    }));
  }, []);

  const handleSelectExpression = useCallback(
    (id: ExpressionId) => {
      setActiveExpression(id);
      const preset = EXPRESSION_PRESETS.find((e) => e.id === id);
      if (!preset) return;
      setParams((prev) => ({
        ...prev,
        angleX: 0,
        angleY: 0,
        angleZ: 0,
        eyeBallX: 0,
        eyeBallY: 0,
        ...preset.overrides,
      }));
      const from = isOverlayRoute ? 'overlay' : 'master';
      syncChannelRef.current?.postMessage({ type: 'expression', id, from });
      pushSyncToServer({ type: 'expression', id, from });
    },
    [isOverlayRoute, pushSyncToServer]
  );

  const handleTriggerMotion = useCallback(
    (id: MotionId) => {
      setActiveMotion({ id, startedAt: performance.now() });
      const from = isOverlayRoute ? 'overlay' : 'master';
      syncChannelRef.current?.postMessage({ type: 'motion', id, from });
      pushSyncToServer({ type: 'motion', id, from });
    },
    [isOverlayRoute, pushSyncToServer]
  );

  const handleResetParams = useCallback(() => {
    setActiveExpression('normal');
    setActiveMotion(null);
    setParams({ ...DEFAULT_RIG_PARAMS });
    showToast(tr('全部参数已归零', 'All parameters reset'));
  }, [showToast]);

  const visibleBuiltInPresets = builtInPresets.filter((p) => !hiddenPresetIds.includes(p.id));
  const hiddenBuiltInCount = builtInPresets.length - visibleBuiltInPresets.length;
  const hairParts = model.parts.filter((p) => p.group === 'hair');
  const hasHairAdjustments = hairParts.some(
    (p) =>
      Math.abs(p.offsetX ?? 0) > 0.01 ||
      Math.abs(p.offsetY ?? 0) > 0.01 ||
      Math.abs((p.scale ?? 1) - 1) > 0.002 ||
      Boolean(p.keyformOffsets && Object.keys(p.keyformOffsets).length > 0)
  );

  const handleSwitchBuiltIn = useCallback(
    (preset: AvatarModel) => {
      setModel(applySavedHairAdjustments(preset));
      setNoModelAvailable(false);
      setActiveModelId(preset.id);
      setParams({ ...DEFAULT_RIG_PARAMS });
      setActiveExpression('normal');
      if (isOverlayRoute) {
        syncChannelRef.current?.postMessage({ type: 'model', modelId: preset.id, from: 'overlay' });
        pushSyncToServer({ type: 'model', modelId: preset.id, from: 'overlay' });
      }
      showToast(tr(`已切换至 ${preset.name}`, `Switched to ${preset.id.includes('pro') ? 'Painterly v3' : 'Cel Edition'}`));
    },
    [isOverlayRoute, pushSyncToServer, showToast, tr]
  );

  const handleHideBuiltIn = useCallback(
    async (presetId: string) => {
      const nextHidden = Array.from(new Set([...hiddenPresetIds, presetId]));
      setHiddenPresetIds(nextHidden);
      saveHiddenPresetIds(nextHidden);

      if (model.id === presetId) {
        const remainingBuiltIns = builtInPresets.filter((p) => !nextHidden.includes(p.id));
        if (remainingBuiltIns[0]) {
          setModel(applySavedHairAdjustments(remainingBuiltIns[0]));
          setActiveModelId(remainingBuiltIns[0].id);
          setNoModelAvailable(false);
        } else if (historyRecords[0]) {
          const custom = await loadHistoryModel(historyRecords[0].id);
          if (custom) {
            setModel(applySavedHairAdjustments(custom));
            setActiveModelId(custom.id);
            setNoModelAvailable(false);
          } else {
            setModel(EMPTY_MODEL);
            setNoModelAvailable(true);
          }
        } else {
          setModel(EMPTY_MODEL);
          setNoModelAvailable(true);
        }
      }
      showToast(tr('已移除该默认示例角色（可在角色库随时恢复）', 'Demo avatar hidden (restorable in Library)'));
    },
    [hiddenPresetIds, model.id, builtInPresets, historyRecords, showToast]
  );

  const handleRestoreBuiltIns = useCallback(() => {
    setHiddenPresetIds([]);
    saveHiddenPresetIds([]);
    if (noModelAvailable && builtInPresets[0]) {
      setModel(applySavedHairAdjustments(builtInPresets[0]));
      setActiveModelId(builtInPresets[0].id);
      setNoModelAvailable(false);
    }
    showToast(tr('已恢复全部默认示例角色', 'Default demo avatars restored'));
  }, [noModelAvailable, builtInPresets, showToast]);

  const handlePatchHairPart = useCallback(
    (partId: string, patch: PartTransformPatch) => {
      setModel((curr) => {
        const nextParts = curr.parts.map((p) =>
          p.id === partId
            ? {
                ...p,
                offsetX: patch.offsetX ?? p.offsetX ?? 0,
                offsetY: patch.offsetY ?? p.offsetY ?? 0,
                scale: patch.scale ?? p.scale ?? 1,
                keyformOffsets:
                  'keyformOffsets' in patch ? patch.keyformOffsets : p.keyformOffsets,
              }
            : p
        );
        const allMap = loadHairAdjustMap();
        const modelMap: Record<string, PartTransformPatch> = {};
        for (const p of nextParts) {
          if (
            p.group === 'hair' &&
            ((p.offsetX ?? 0) !== 0 ||
              (p.offsetY ?? 0) !== 0 ||
              (p.scale ?? 1) !== 1 ||
              (p.keyformOffsets && Object.keys(p.keyformOffsets).length > 0))
          ) {
            modelMap[p.id] = {
              offsetX: p.offsetX ?? 0,
              offsetY: p.offsetY ?? 0,
              scale: p.scale ?? 1,
              keyformOffsets: p.keyformOffsets,
            };
          }
        }
        allMap[curr.id] = modelMap;
        saveHairAdjustMap(allMap);
        syncChannelRef.current?.postMessage({ type: 'hair_adjust', modelId: curr.id, patches: modelMap });
        pushSyncToServer({ type: 'hair_adjust', modelId: curr.id, patches: modelMap });
        return { ...curr, parts: nextParts };
      });
    },
    [pushSyncToServer]
  );

  const handleResetHairPart = useCallback(
    (partId: string) => {
      handlePatchHairPart(partId, { offsetX: 0, offsetY: 0, scale: 1, keyformOffsets: undefined });
    },
    [handlePatchHairPart]
  );

  const handleResetAllHair = useCallback(() => {
    setModel((curr) => {
      const nextParts = curr.parts.map((p) =>
        p.group === 'hair' ? { ...p, offsetX: 0, offsetY: 0, scale: 1, keyformOffsets: undefined } : p
      );
      const allMap = loadHairAdjustMap();
      delete allMap[curr.id];
      saveHairAdjustMap(allMap);
      syncChannelRef.current?.postMessage({ type: 'hair_adjust', modelId: curr.id, patches: {} });
      pushSyncToServer({ type: 'hair_adjust', modelId: curr.id, patches: {} });
      return { ...curr, parts: nextParts };
    });
    showToast(tr('全部头发微调已归零', 'All hair adjustments reset'));
  }, [pushSyncToServer, showToast, tr]);

  const handleModelReady = useCallback(
    async (next: AvatarModel) => {
      setModel(applySavedHairAdjustments(next));
      setNoModelAvailable(false);
      setActiveModelId(next.id);
      setParams({ ...DEFAULT_RIG_PARAMS });
      setActiveExpression('normal');
      try {
        await saveHistoryModel(next, 'created');
        await refreshHistory();
      } catch {
        // ignore quota errors
      }
      showToast(`已载入「${next.name}」（${next.parts.length} 层）`);
    },
    [refreshHistory, showToast]
  );

  const handleImportFile = useCallback(
    async (file: File) => {
      try {
        const imported = await importAvatarFile(file);
        await saveHistoryModel(imported, 'imported');
        await refreshHistory();
        setModel(applySavedHairAdjustments(imported));
        setNoModelAvailable(false);
        setActiveModelId(imported.id);
        showToast(`已导入「${imported.name}」（${imported.parts.length} 层）`);
      } catch (err: any) {
        showToast(err?.message || '导入失败');
        throw err;
      }
    },
    [refreshHistory, showToast]
  );

  const handleRegeneratePart = useCallback(
    async (part: RigPart) => {
      try {
        showToast(`正在调用 Nano Banana 3 重绘「${part.name}」...`);
        const res = await regeneratePartApi({
          sourceImageUrl: model.sourceImageUrl,
          role: part.role,
          landmarks: model.landmarks,
          width: model.width,
          height: model.height,
        });
        const processed = await postProcessDecomposedParts(
          model.sourceImageUrl,
          [res.part],
          model.landmarks,
          model.width,
          model.height
        );
        const updatedMain = processed.find((p) => p.role === part.role) || processed[0];
        if (!updatedMain) throw new Error('重绘结果为空');
        setModel((m) => ({
          ...m,
          parts: m.parts.map((p) =>
            p.id === part.id
              ? { ...p, imageUrl: updatedMain.imageUrl, bounds: updatedMain.bounds, fullCanvas: false }
              : p
          ),
        }));
        showToast(`「${part.name}」已完成重绘与像素对齐`);
      } catch (err: any) {
        showToast(err?.message || '重绘失败');
      }
    },
    [model, showToast]
  );

  const handleExportZip = async () => {
    if (isExporting) return;
    setIoMenuOpen(false);
    setIsExporting(true);
    try {
      await exportRigBundleZip(model);
      showToast(tr('已导出实时运行包 (.zip)', 'Exported live rig bundle (.zip)'));
    } catch {
      showToast('ZIP 导出失败');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportPsd = async () => {
    if (isExporting) return;
    setIoMenuOpen(false);
    setIsExporting(true);
    try {
      await exportLayeredPsd(model);
      showToast(tr('已导出标准分层 PSD（支持 PS / Live2D Cubism）', 'Exported layered PSD (PS / Live2D Cubism)'));
    } catch (err: any) {
      showToast(err?.message || 'PSD 导出失败');
    } finally {
      setIsExporting(false);
    }
  };

  const handleSnapshot = () => {
    const dataUrl = stageRef.current?.captureSnapshot();
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${model.name}_snapshot.png`;
    a.click();
    showToast(tr('透明 PNG 快照已保存', 'Transparent PNG snapshot saved'));
  };

  const cycleBackground = () => {
    const idx = BG_ORDER.findIndex((b) => b.id === settings.background);
    const next = BG_ORDER[(idx + 1) % BG_ORDER.length];
    setSettings((s) => ({ ...s, background: next.id, darkUi: next.id === 'dark' }));
  };

  const handleToggleTransparentDesktop = async () => {
    try {
      if (desktopRunning) {
        await fetch('/api/desktop/close', { method: 'POST' });
        setDesktopRunning(false);
        showToast(tr('已关闭桌面透明人物', 'Desktop pet closed'));
        return;
      }
      const res = await fetch('/api/desktop/launch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin: window.location.origin }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || '启动失败');
      }
      setDesktopRunning(true);
      setPipMenuOpen(false);
      showToast(tr(json.message || '已启动无边框真透明桌面人物', 'Transparent desktop pet launched'));
    } catch (err: any) {
      showToast(err?.message || '启动桌面透明人物失败，请在终端运行 npm run desktop');
    }
  };

  const handleTogglePresenterPiP = async () => {
    if (pipActive) {
      await stageRef.current?.stopPresenterPiP();
      setPipActive(false);
      showToast(tr('已关闭桌面主播浮窗', 'Browser PiP closed'));
      return;
    }
    try {
      await stageRef.current?.startPresenterPiP(pipBg);
      setPipActive(true);
      setPipMenuOpen(false);
      showToast(tr('桌面置顶主播浮窗已开启（切去其他软件录屏也会持续动）', 'Always-on-top Browser PiP active'));
    } catch (err: any) {
      showToast(err?.message || '开启桌面浮窗失败，请检查浏览器画中画支持');
    }
  };

  const handleCopyOverlayUrl = async (bg: 'transparent' | 'chroma') => {
    const url = `${window.location.origin}/?overlay=1&bg=${bg}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast(
        bg === 'transparent'
          ? tr('已复制 OBS 原生透明源链接', 'Copied OBS transparent overlay URL')
          : tr('已复制绿幕源链接', 'Copied chroma overlay URL')
      );
    } catch {
      showToast(url);
    }
    setPipMenuOpen(false);
  };

  const darkUi = settings.darkUi;
  const panelCls = darkUi ? 'studio-panel-dark text-zinc-100' : 'studio-panel-light text-zinc-900';
  const subtleBtn = darkUi
    ? 'text-zinc-300 hover:bg-white/10 hover:text-white'
    : 'text-zinc-600 hover:bg-zinc-900/6 hover:text-zinc-900';
  const currentBgObj = BG_ORDER.find((b) => b.id === settings.background) || BG_ORDER[0];
  const currentBgLabel = isEn ? currentBgObj.labelEn : currentBgObj.label;
  const exprLabel = (id: ExpressionId) => (isEn ? EXPR_LABELS[id].en : EXPR_LABELS[id].zh);
  const motionLabel = (id: MotionId) => (isEn ? MOTION_LABELS[id].en : MOTION_LABELS[id].zh);

  // ZERO-UI PURE TRANSPARENT / CHROMA OVERLAY & CROSS-PLATFORM BORDERLESS DESKTOP AVATAR MODE
  if (isOverlayRoute) {
    const hotkeyLabel = window.nanoDesktop?.shortcutLabel || '⌘⇧L';
    const swapHotkeyLabel = window.nanoDesktop?.swapShortcutLabel || '⌘⇧S';
    const quickCycleExpr = () => {
      const order: ExpressionId[] = [
        'normal',
        'happy',
        'troubled',
        'wink',
        'tsun',
        'surprised',
        'shy_puff',
        'sleepy',
        'smirk',
      ];
      const next = order[(order.indexOf(activeExpression) + 1) % order.length];
      handleSelectExpression(next);
    };
    const quickSwapAvatar = () => {
      const pool = visibleBuiltInPresets.length > 0 ? visibleBuiltInPresets : builtInPresets;
      if (pool.length < 2) return;
      const idx = pool.findIndex((p) => p.id === model.id);
      const next = pool[(idx + 1) % pool.length];
      if (next) handleSwitchBuiltIn(next);
    };

    return (
      <div className="group relative w-full min-h-[100dvh] h-[100dvh] overflow-hidden bg-transparent">
        {/* Non-hidden micro-sized invisible video element so Chromium/Electron NEVER suspends webcam decoding */}
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className="fixed bottom-0 right-0 w-16 h-12 opacity-[0.001] pointer-events-none"
        />

        <Live2DStage
          ref={stageRef}
          model={model}
          manualParams={params}
          settings={settings}
          mocapSettings={mocapSettings}
          faceTrackerRef={faceTrackerRef}
          audioAnalyzerRef={audioAnalyzerRef}
          overlayCanvasRef={overlayCanvasRef}
          activeMotion={activeMotion}
          highlightedPartId={null}
          overlayMode
          desktopMode={isDesktopRoute}
          remoteParamsRef={remoteParamsRef}
          globalCursorRef={isDesktopRoute ? globalCursorRef : undefined}
          onDesktopMoveWindow={(dx, dy) => window.nanoDesktop?.moveWindowBy(dx, dy)}
          onDesktopResizeWindow={(factor) => window.nanoDesktop?.resizeWindowBy(factor)}
          onFpsUpdate={setFps}
          onZoomChange={setZoom}
          onTelemetrySample={setTelemetry}
          onLandmarksChange={() => {}}
          onMotionComplete={() => setActiveMotion(null)}
        />

        {/* Hover-only ultra-minimal micro-control pill (auto-compacts & scales smoothly when pet is shrunk!) */}
        {isDesktopRoute && !desktopClickThrough && (() => {
          const compactBar = desktopViewportW < 400;
          const hideExprText = desktopViewportW < 285;
          const estBarW = compactBar
            ? (hideExprText ? 210 : 254) + (remoteSyncActive ? 22 : 0)
            : (remoteSyncActive ? 412 : 344);
          const barScale = Math.max(0.7, Math.min(1, (desktopViewportW - 16) / estBarW));
          return (
            <div className="fixed bottom-2.5 inset-x-0 z-40 flex justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-200 pointer-events-none">
              <div
                style={{ transform: `scale(${barScale.toFixed(3)})` }}
                className="pointer-events-auto origin-bottom rounded-full bg-zinc-950/82 border border-white/15 backdrop-blur-md px-1.5 py-1 flex items-center gap-0.5 text-zinc-100 shadow-lg"
              >
                {remoteSyncActive && (
                  compactBar ? (
                    <span
                      title={tr('主站联动中（单摄像头双端同步）', 'Synced live with Studio (single-cam sync)')}
                      className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-500/20 border border-emerald-400/35 shrink-0"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    </span>
                  ) : (
                    <span
                      title={tr('正同步主网页控制台的实时面捕 / 表情 / 音频口型（单摄像头双端同步）', 'Synced live with Studio webcam / mic / expressions (single-cam sync)')}
                      className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 border border-emerald-400/35 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 whitespace-nowrap"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      {tr('主站联动', 'Synced')}
                    </span>
                  )
                )}
                <button
                  type="button"
                  onClick={() => void handleToggleAudio()}
                  title={tr('开启/关闭本地麦克风说话口型（主站已开音捕时会自动同步）', 'Toggle local mic lip-sync (auto-synced when Studio mic is active)')}
                  className={`inline-flex items-center gap-1 rounded-full ${compactBar ? 'p-1.5' : 'px-2 py-1'} text-[10.5px] font-semibold cursor-pointer whitespace-nowrap transition ${
                    mocapSettings.audioLipSync ? 'bg-orange-600 text-white' : 'hover:bg-white/15'
                  }`}
                >
                  <Microphone className="w-3.5 h-3.5" weight={mocapSettings.audioLipSync ? 'fill' : 'regular'} />
                  {!compactBar && tr('说话', 'Mic')}
                </button>
                <button
                  type="button"
                  disabled={telemetry.loading}
                  onClick={() => void handleToggleWebcam()}
                  title={tr('独立开启摄像头面捕（主站已开面捕时无需重复开启）', 'Toggle standalone webcam tracking (auto-synced from Studio if open)')}
                  className={`inline-flex items-center gap-1 rounded-full ${compactBar ? 'p-1.5' : 'px-2 py-1'} text-[10.5px] font-semibold cursor-pointer whitespace-nowrap transition disabled:opacity-70 ${
                    telemetry.active ? 'bg-orange-600 text-white' : 'hover:bg-white/15'
                  }`}
                >
                  {telemetry.loading ? (
                    <SpinnerGap className="w-3.5 h-3.5 animate-spin text-orange-400" />
                  ) : (
                    <VideoCamera className="w-3.5 h-3.5" weight={telemetry.active ? 'fill' : 'regular'} />
                  )}
                  {!compactBar && (telemetry.loading ? tr('加载中', 'Load') : tr('面捕', 'Cam'))}
                </button>
                <button
                  type="button"
                  onClick={quickCycleExpr}
                  title={tr(`切换表情（当前：${exprLabel(activeExpression)}）`, `Cycle expression (${exprLabel(activeExpression)})`)}
                  className={`inline-flex items-center gap-1 rounded-full ${hideExprText ? 'p-1.5' : 'px-2 py-1'} text-[10.5px] font-medium hover:bg-white/15 cursor-pointer whitespace-nowrap`}
                >
                  <Smiley className="w-3.5 h-3.5 text-orange-400" />
                  {!hideExprText && exprLabel(activeExpression)}
                </button>
                <button
                  type="button"
                  onClick={() => window.nanoDesktop?.swapScreenSide?.()}
                  title={tr(`一键换边（左 ⇄ 右，避开右下角确认按钮 · ${swapHotkeyLabel}）`, `Swap screen side Left ⇄ Right (${swapHotkeyLabel})`)}
                  className={`inline-flex items-center gap-1 rounded-full ${compactBar ? 'p-1.5' : 'px-2 py-1'} text-[10.5px] font-medium hover:bg-white/15 cursor-pointer whitespace-nowrap`}
                >
                  <ArrowsLeftRight className="w-3.5 h-3.5 text-sky-400" />
                  {!compactBar && tr('换边', 'Side')}
                </button>
                <button
                  type="button"
                  onClick={quickSwapAvatar}
                  title={tr('切换内置角色', 'Switch avatar')}
                  className="p-1.5 rounded-full hover:bg-white/15 cursor-pointer"
                >
                  <Swap className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => window.nanoDesktop?.setClickThrough(true)}
                  title={tr(`锁定鼠标穿透（录屏防误触，按 ${hotkeyLabel} 解锁）`, `Lock click-through (press ${hotkeyLabel} to unlock)`)}
                  className="p-1.5 rounded-full hover:bg-white/15 cursor-pointer"
                >
                  {desktopClickThrough ? <LockSimple className="w-3.5 h-3.5 text-orange-400" /> : <LockSimpleOpen className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => window.nanoDesktop?.closeWindow()}
                  title={tr('关闭桌面人物', 'Close desktop pet')}
                  className="p-1.5 rounded-full hover:bg-white/20 text-zinc-300 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })()}

        {toast && (
          <div className="fixed top-3 left-1/2 -translate-x-1/2 z-50 rounded-full bg-zinc-950/85 border border-white/15 px-3 py-1 text-[11px] font-medium text-white shadow-lg whitespace-nowrap pointer-events-none">
            {toast}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative w-full min-h-[100dvh] h-[100dvh] overflow-hidden">
      {/* FULL-BLEED GALLERY WEBGL2 STAGE (80%+ unobstructed viewport) */}
      <Live2DStage
        ref={stageRef}
        model={model}
        manualParams={params}
        settings={settings}
        mocapSettings={mocapSettings}
        faceTrackerRef={faceTrackerRef}
        audioAnalyzerRef={audioAnalyzerRef}
        overlayCanvasRef={overlayCanvasRef}
        activeMotion={activeMotion}
        highlightedPartId={highlightedPartId}
        onFpsUpdate={setFps}
        onZoomChange={setZoom}
        onEffectiveParamsSample={(liveP) => {
          // Only stream continuous 30 Hz poses during active webcam / audio / demo / manual drive!
          // In idle cursor mode, Desktop Pet runs natively at 60 FPS with zero network overhead,
          // while expressions/motions/models sync instantly via 1-shot bidirectional events!
          if (!continuousStreamActiveRef.current) return;
          syncChannelRef.current?.postMessage({ type: 'params', params: liveP });
          if ((overlayClientCountRef.current > 0 || desktopRunningRef.current) && !syncPushInFlightRef.current) {
            const now = performance.now();
            if (now - lastSyncPushAtRef.current >= 32) {
              lastSyncPushAtRef.current = now;
              syncPushInFlightRef.current = true;
              fetch('/api/sync/push', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ type: 'params', params: liveP }),
              })
                .catch(() => {})
                .finally(() => {
                  syncPushInFlightRef.current = false;
                });
            }
          }
        }}
        onLiveFrameRef={liveFrameRef}
        onAudioBarsRef={audioBarsRef}
        onDynamicZChange={setDynamicZIds}
        onPiPStateChange={setPipActive}
        onTelemetrySample={setTelemetry}
        onLandmarksChange={(nextLm: AvatarLandmarks) => setModel((m) => ({ ...m, landmarks: nextLm }))}
        onMotionComplete={() => setActiveMotion(null)}
      />

      {modelLoading && (
        <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-zinc-100/90 dark:bg-zinc-950/90 backdrop-blur-sm">
          <SpinnerGap className="w-7 h-7 animate-spin text-orange-600 mb-2" />
          <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
            {tr('正在载入高精分层模型...', 'Loading layered Live2D rig...')}
          </span>
        </div>
      )}

      {!modelLoading && noModelAvailable && (
        <div className="fixed inset-0 z-20 flex items-center justify-center pointer-events-none px-4">
          <div className={`pointer-events-auto max-w-sm w-full rounded-2xl border p-6 text-center space-y-3 shadow-xl ${panelCls}`}>
            <div className="w-11 h-11 mx-auto rounded-xl bg-orange-600/15 text-orange-600 flex items-center justify-center">
              <Sparkle className="w-6 h-6" weight="fill" />
            </div>
            <div className="text-sm font-bold">{tr('当前舞台为空', 'Stage is Empty')}</div>
            <p className={`text-xs leading-relaxed ${darkUi ? 'text-zinc-400' : 'text-zinc-500'}`}>
              {tr(
                '你已移除默认示例角色。现在可以上传立绘用 Nano Banana 3 一键拆件、导入已有的 PSD / ZIP 模型，或随时恢复默认示例。',
                'Default demo avatars are hidden. Upload art to decompose with Nano Banana 3, import a PSD / ZIP rig, or restore demo samples.'
              )}
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCreatorOpen(true)}
                className="rounded-lg bg-orange-600 hover:bg-orange-700 text-white px-3.5 py-2 text-xs font-semibold cursor-pointer"
              >
                {tr('新建 / 导入角色', 'Create / Import')}
              </button>
              {hiddenBuiltInCount > 0 && (
                <button
                  type="button"
                  onClick={handleRestoreBuiltIns}
                  className={`rounded-lg border px-3 py-2 text-xs font-semibold cursor-pointer ${
                    darkUi ? 'border-white/15 hover:bg-white/10' : 'border-zinc-900/15 hover:bg-zinc-900/5'
                  }`}
                >
                  {tr('恢复默认示例', 'Restore Demos')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TOP-LEFT FLOATING BRAND & CHARACTER SWITCHER (Zero full-width navbar!) */}
      <div
        className={`fixed top-4 left-4 z-30 h-11 px-2 rounded-2xl border flex items-center gap-1.5 ${panelCls}`}
      >
        <div className="flex items-center gap-2 pl-1 pr-2">
          <div className="w-7 h-7 rounded-lg bg-orange-600 text-white flex items-center justify-center font-mono-num text-[11px] font-bold tracking-tight shrink-0">
            07
          </div>
          <span className="text-[13px] font-bold tracking-tight whitespace-nowrap">NanoLive2D</span>
        </div>

        <div className={`w-px h-5 ${darkUi ? 'bg-white/10' : 'bg-zinc-900/10'}`} />

        {/* Instant Character Switcher Pills */}
        <div className="flex items-center gap-1">
          {visibleBuiltInPresets.map((preset) => {
            const active = model.id === preset.id;
            const shortName = preset.id.includes('pro')
              ? tr('厚涂版', 'Painterly')
              : tr('赛璐璐', 'Cel');
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSwitchBuiltIn(preset)}
                className={`rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition active:scale-[0.97] cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-orange-600 text-white shadow-xs'
                    : subtleBtn
                }`}
              >
                {shortName}
              </button>
            );
          })}
          {!noModelAvailable && !visibleBuiltInPresets.some((p) => p.id === model.id) && model.id !== 'loading' && (
            <span className="rounded-lg bg-orange-600 text-white px-2.5 py-1 text-[11.5px] font-semibold max-w-[120px] truncate">
              {model.name}
            </span>
          )}
          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            title={tr('打开角色库（支持删除/隐藏默认示例与管理自定义角色）', 'Open Character Library (remove/restore demos & manage avatars)')}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium transition cursor-pointer whitespace-nowrap ${subtleBtn}`}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{tr('角色库', 'Library')}</span>
          </button>
        </div>

        <div className={`w-px h-5 ${darkUi ? 'bg-white/10' : 'bg-zinc-900/10'}`} />

        <button
          type="button"
          onClick={() => setCreatorOpen(true)}
          className="inline-flex items-center gap-1 rounded-lg bg-orange-600 hover:bg-orange-700 text-white px-2.5 py-1.5 text-[11.5px] font-semibold transition active:scale-[0.97] cursor-pointer whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" weight="bold" />
          {tr('拆件', 'Rig')}
        </button>
      </div>

      {/* TOP-RIGHT COMPACT UTILITY CAPSULE */}
      <div
        className={`fixed top-4 right-4 z-30 h-11 px-1.5 rounded-2xl border flex items-center gap-1 ${panelCls}`}
      >
        <input
          ref={importInputRef}
          type="file"
          accept=".zip,.psd"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void handleImportFile(f);
          }}
        />

        {/* Presenter Always-On-Top PiP & OBS Transparent Overlay Menu */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setIoMenuOpen(false);
              setPipMenuOpen((v) => !v);
            }}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold transition cursor-pointer whitespace-nowrap ${
              pipActive || pipMenuOpen ? 'bg-orange-600 text-white' : subtleBtn
            }`}
          >
            <PictureInPicture className="w-3.5 h-3.5" weight={pipActive || desktopRunning ? 'fill' : 'regular'} />
            {desktopRunning
              ? tr('透明桌宠运行中', 'Pet Active')
              : pipActive
              ? tr('浮窗直播中', 'PiP Live')
              : tr('主播浮窗', 'Overlay')}
          </button>

          <AnimatePresence>
            {pipMenuOpen && (
              <motion.div
                initial={prefersReduced ? false : { opacity: 0, y: -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={prefersReduced ? undefined : { opacity: 0, y: -6, scale: 0.98 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                className={`absolute right-0 mt-2 w-72 rounded-xl border p-3 z-40 space-y-2.5 ${panelCls}`}
              >
                {/* HERO OPTION: TRUE BORDERLESS PIXEL-TRANSPARENT CROSS-PLATFORM DESKTOP PET */}
                <div className={`rounded-xl border p-2.5 space-y-2 ${darkUi ? 'border-orange-500/30 bg-orange-500/8' : 'border-orange-500/25 bg-orange-50/75'}`}>
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] font-bold flex items-center gap-1.5">
                      <Desktop className="w-3.5 h-3.5 text-orange-600" weight="fill" />
                      {tr('真透明无边框桌宠', 'Transparent Desktop Pet')}
                    </span>
                    <span className="rounded bg-orange-600/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-orange-600 dark:text-orange-400">
                      Win / macOS
                    </span>
                  </div>
                  <p className={`text-[10.5px] leading-relaxed ${darkUi ? 'text-zinc-300' : 'text-zinc-600'}`}>
                    {tr(
                      '100% 透明镂空置顶悬浮，支持单摄像头联动（在主网页开启面捕/音捕后自动实时驱动桌宠），⌘⇧L / Ctrl+Shift+L 切换鼠标穿透。',
                      '100% alpha-transparent always-on-top avatar with single-cam live sync from Studio. Press ⌘⇧L / Ctrl+Shift+L for click-through.'
                    )}
                  </p>
                  {overlayClientCount > 0 && (
                    <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                      {tr(
                        `已连接 ${overlayClientCount} 个桌面/OBS 窗口（单面捕实时同步中）`,
                        `${overlayClientCount} desktop/OBS overlay synced live`
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (!isLocalHost) {
                        window.open('https://github.com/Return7-T/nano-live2d-studio#-教程一windows--macos-真透明无边框桌宠单摄像头联动', '_blank');
                        return;
                      }
                      void handleToggleTransparentDesktop();
                    }}
                    className={`w-full inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition active:scale-[0.98] cursor-pointer whitespace-nowrap ${
                      desktopRunning
                        ? 'bg-zinc-800 hover:bg-zinc-700 text-white'
                        : 'bg-orange-600 hover:bg-orange-700 text-white shadow-xs'
                    }`}
                  >
                    <Desktop className="w-4 h-4" weight="fill" />
                    {!isLocalHost
                      ? tr('下载开源版启动透明桌宠 (GitHub)', 'Download Open-Source Desktop Pet')
                      : desktopRunning
                      ? tr('关闭透明桌宠窗口', 'Close Desktop Pet')
                      : tr('一键启动透明桌宠', 'Launch Desktop Pet')}
                  </button>
                </div>

                {/* SECONDARY: BROWSER PIP & OBS TRANSPARENT SOURCE */}
                <div className={`pt-2 border-t space-y-2 ${darkUi ? 'border-white/10' : 'border-zinc-900/10'}`}>
                  <div className="flex items-center justify-between">
                    <span className={`text-[10.5px] font-semibold ${darkUi ? 'text-zinc-400' : 'text-zinc-500'}`}>
                      {tr('浏览器画中画 (PiP) 与 OBS 透明源', 'Browser PiP & OBS Transparent Source')}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1">
                    {[
                      { id: 'dark' as const, label: tr('暗夜棚', 'Dark') },
                      { id: 'light' as const, label: tr('浅灰棚', 'Light') },
                      { id: 'chroma' as const, label: tr('绿幕抠像', 'Chroma') },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setPipBg(opt.id);
                          stageRef.current?.setPresenterPiPBackground(opt.id);
                        }}
                        className={`rounded-lg py-1 text-[10.5px] font-semibold transition cursor-pointer ${
                          pipBg === opt.id
                            ? 'bg-orange-600 text-white'
                            : darkUi
                            ? 'bg-white/6 text-zinc-300 hover:bg-white/12'
                            : 'bg-zinc-900/5 text-zinc-600 hover:bg-zinc-900/10'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleTogglePresenterPiP()}
                    className={`w-full inline-flex items-center justify-center gap-1.5 rounded-lg border py-1.5 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap ${
                      pipActive
                        ? 'border-orange-500 bg-orange-600 text-white'
                        : darkUi
                        ? 'border-white/12 text-zinc-200 hover:bg-white/8'
                        : 'border-zinc-900/12 text-zinc-700 hover:bg-zinc-900/5'
                    }`}
                  >
                    <PictureInPicture className="w-3.5 h-3.5" />
                    {pipActive ? tr('关闭网页画中画 (PiP)', 'Stop Browser PiP') : tr('弹出网页画中画 (PiP)', 'Pop Out Browser PiP')}
                  </button>

                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() => void handleCopyOverlayUrl('transparent')}
                      className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[10.5px] font-medium cursor-pointer ${subtleBtn}`}
                    >
                      <Copy className="w-3 h-3" />
                      {tr('复制 OBS 透明源', 'Copy OBS URL')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPipMenuOpen(false);
                        window.open(`${window.location.origin}/?overlay=1&bg=transparent`, '_blank', 'width=460,height=600');
                      }}
                      className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[10.5px] font-medium cursor-pointer ${subtleBtn}`}
                    >
                      <ArrowSquareOut className="w-3 h-3" />
                      {tr('打开纯画布', 'Open Overlay')}
                    </button>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Compact Import/Export Menu */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setPipMenuOpen(false);
              setIoMenuOpen((v) => !v);
            }}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium transition cursor-pointer whitespace-nowrap ${
              ioMenuOpen ? 'bg-orange-600 text-white' : subtleBtn
            }`}
          >
            <DownloadSimple className="w-3.5 h-3.5" />
            {tr('导入导出', 'Export')}
          </button>

          <AnimatePresence>
            {ioMenuOpen && (
              <motion.div
                initial={prefersReduced ? false : { opacity: 0, y: -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={prefersReduced ? undefined : { opacity: 0, y: -6, scale: 0.98 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                className={`absolute right-0 mt-2 w-52 rounded-xl border p-1.5 z-40 ${panelCls}`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setIoMenuOpen(false);
                    importInputRef.current?.click();
                  }}
                  className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer ${subtleBtn}`}
                >
                  <UploadSimple className="w-4 h-4 text-orange-600" />
                  {tr('导入 .zip / .psd', 'Import .zip / .psd')}
                </button>
                <button
                  type="button"
                  onClick={handleExportZip}
                  disabled={isExporting}
                  className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer disabled:opacity-50 ${subtleBtn}`}
                >
                  <DownloadSimple className="w-4 h-4 text-orange-600" />
                  {tr('导出运行包 (.zip)', 'Export Rig Bundle (.zip)')}
                </button>
                <button
                  type="button"
                  onClick={handleExportPsd}
                  disabled={isExporting}
                  className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer disabled:opacity-50 ${subtleBtn}`}
                >
                  <FileCode className="w-4 h-4 text-orange-600" />
                  {tr('导出分层 PSD', 'Export Layered PSD')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIoMenuOpen(false);
                    handleSnapshot();
                  }}
                  className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer ${subtleBtn}`}
                >
                  <Camera className="w-4 h-4 text-orange-600" />
                  {tr('保存透明 PNG 快照', 'Save Transparent PNG')}
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <button
          type="button"
          onClick={cycleBackground}
          title={tr('切换舞台背景（浅灰棚 / 暗夜棚 / 透明 / 绿幕）', 'Cycle Stage Background (Light / Dark / Alpha / Chroma)')}
          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-medium transition cursor-pointer whitespace-nowrap ${subtleBtn}`}
        >
          <Stack className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">{currentBgLabel}</span>
        </button>

        <button
          type="button"
          onClick={() =>
            setSettings((s) => ({
              ...s,
              darkUi: !s.darkUi,
              background: !s.darkUi ? 'dark' : 'studio',
            }))
          }
          title={tr('切换明暗主题', 'Toggle Light / Dark Theme')}
          className={`p-1.5 rounded-lg transition cursor-pointer ${subtleBtn}`}
        >
          {darkUi ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        {/* Bilingual Language Switcher (中文 / EN) */}
        <button
          type="button"
          onClick={toggleLocale}
          title={tr('Switch interface to English', '切换界面为简体中文')}
          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap ${subtleBtn}`}
        >
          <Globe className="w-3.5 h-3.5" />
          <span>{locale === 'zh' ? 'EN' : '中'}</span>
        </button>

        <button
          type="button"
          onClick={() => setApiModalOpen(true)}
          title={tr('配置官方 Google Gemini API Key', 'Configure Google Gemini API Key')}
          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap ${
            hasApiKey
              ? darkUi
                ? 'text-emerald-400 hover:bg-white/8'
                : 'text-emerald-700 hover:bg-zinc-900/6'
              : 'text-orange-600 hover:bg-orange-500/10'
          }`}
        >
          <Key className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">{hasApiKey ? 'API' : tr('配置 Key', 'API Key')}</span>
        </button>

        <div className={`w-px h-5 ${darkUi ? 'bg-white/10' : 'bg-zinc-900/10'}`} />

        <button
          type="button"
          onClick={() => setInspectorOpen((v) => !v)}
          title={inspectorOpen ? tr('收起实时参数面板', 'Hide Parameters Panel') : tr('展开实时参数面板', 'Show Parameters Panel')}
          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition cursor-pointer whitespace-nowrap ${
            inspectorOpen ? 'bg-orange-600/14 text-orange-600 dark:text-orange-400' : subtleBtn
          }`}
        >
          <SidebarSimple className="w-4 h-4" weight={inspectorOpen ? 'fill' : 'regular'} />
          <span className="hidden md:inline">{tr('参数', 'Panel')}</span>
        </button>
      </div>

      {/* FLOATING PICTURE-IN-PICTURE MOCAP POD (Always mounted, slides open on demand) */}
      <MocapPod
        open={mocapPodOpen}
        darkUi={darkUi}
        mocapSettings={mocapSettings}
        telemetry={telemetry}
        audioFileName={audioFileName}
        audioFilePlaying={audioFilePlaying}
        audioBarsRef={audioBarsRef}
        videoRef={videoRef}
        overlayCanvasRef={overlayCanvasRef}
        onClose={() => setMocapPodOpen(false)}
        onToggleWebcam={() => void handleToggleWebcam()}
        onToggleAudio={() => void handleToggleAudio()}
        onLoadAudioFile={(file) => void handleLoadAudioFile(file)}
        onToggleAudioFilePlay={() => void handleToggleAudioFilePlay()}
        onStopAudioFile={handleStopAudioFile}
        onCalibrateNeutral={() => {
          faceTrackerRef.current.calibrateNeutral();
          showToast(tr('已校准当前正脸为零点', 'Neutral face pose calibrated'));
        }}
        onUpdateMocapSettings={(patch) => setMocapSettings((m) => ({ ...m, ...patch }))}
      />

      {/* RIGHT FLOATING 60FPS LIVE TELEMETRY, COLOR GRADING, LAYERS & ENGINE RACK */}
      <AnimatePresence>
        {inspectorOpen && (
          <motion.div
            initial={prefersReduced ? false : { opacity: 0, x: 18 }}
            animate={{ opacity: 1, x: 0 }}
            exit={prefersReduced ? undefined : { opacity: 0, x: 18 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          >
            <RightInspector
              darkUi={darkUi}
              model={model}
              params={params}
              dynamicZIds={dynamicZIds}
              liveFrameRef={liveFrameRef}
              settings={settings}
              highlightedPartId={highlightedPartId}
              hasApiKey={hasApiKey}
              onParamChange={handleParamChange}
              onBatchParamsChange={handleBatchParamsChange}
              onResetParams={handleResetParams}
              onToggleSetting={handleToggleEngineSetting}
              onBlinkRateChange={(rate: BlinkRate) => setSettings((s) => ({ ...s, blinkRate: rate }))}
              onTriggerBlinkNow={() => stageRef.current?.triggerBlinkNow()}
              onSoloPartChange={(partId) => setSettings((s) => ({ ...s, soloPartId: partId }))}
              onTogglePartVisible={(partId) =>
                setModel((m) => ({
                  ...m,
                  parts: m.parts.map((p) => (p.id === partId ? { ...p, visible: !p.visible } : p)),
                }))
              }
              onChangePartOpacity={(partId, opacity) =>
                setModel((m) => ({
                  ...m,
                  parts: m.parts.map((p) => (p.id === partId ? { ...p, opacity } : p)),
                }))
              }
              onChangePartClip={(partId, clipBy, invertMask) =>
                setModel((m) => ({
                  ...m,
                  parts: m.parts.map((p) =>
                    p.id === partId ? { ...p, clipBy, invertMask: clipBy ? Boolean(invertMask) : false } : p
                  ),
                }))
              }
              onMovePartZ={(partId, dir) =>
                setModel((m) => ({
                  ...m,
                  parts: m.parts.map((p) =>
                    p.id === partId ? { ...p, zIndex: p.zIndex + (dir === 'up' ? 2 : -2) } : p
                  ),
                }))
              }
              onHighlightPart={setHighlightedPartId}
              onRegeneratePart={(part) => void handleRegeneratePart(part)}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* HAIR FIT MICRO-ADJUSTER POPOVER (Multi-angle Keyform Calibration + Auto 4-Corner Synthesis) */}
      <HairAdjustPopover
        open={hairAdjustOpen}
        darkUi={darkUi}
        hairParts={hairParts}
        onClose={() => setHairAdjustOpen(false)}
        onHighlightPart={setHighlightedPartId}
        onPatchPart={handlePatchHairPart}
        onSelectKeyformPose={handleSelectKeyformPose}
        onResetPart={handleResetHairPart}
        onResetAllHair={handleResetAllHair}
      />

      {/* BOTTOM-CENTER UNFOLDED TWO-TIER CINEMA COMMAND DOCK (Expressions & Motions BOTH always visible!) */}
      <div
        className={`fixed bottom-3.5 left-1/2 -translate-x-1/2 z-30 max-w-[calc(100vw-24px)] rounded-2xl border px-2.5 py-1.5 flex flex-col gap-1.5 ${panelCls}`}
      >
        {/* TOP TIER: Unfolded Expressions (8) + Motions (5) Side-by-Side (Zero Folding!) */}
        <div className="flex items-center gap-1.5 overflow-x-auto studio-scroll">
          <div className="flex items-center gap-1 shrink-0">
            <span
              className={`inline-flex items-center gap-1 px-1.5 text-[10.5px] font-semibold whitespace-nowrap ${
                darkUi ? 'text-zinc-400' : 'text-zinc-500'
              }`}
            >
              <Smiley className="w-3.5 h-3.5 text-orange-600" weight="fill" />
              {tr('表情', 'Expr')}
            </span>
            {EXPRESSION_PRESETS.map((expr) => {
              const active = activeExpression === expr.id;
              return (
                <button
                  key={expr.id}
                  type="button"
                  onClick={() => handleSelectExpression(expr.id)}
                  className={`rounded-lg px-2 py-1 text-[11px] font-medium transition active:scale-[0.97] cursor-pointer whitespace-nowrap ${
                    active ? 'bg-orange-600 text-white shadow-xs' : subtleBtn
                  }`}
                >
                  {exprLabel(expr.id)}
                </button>
              );
            })}
          </div>

          <div className={`w-px h-4 shrink-0 ${darkUi ? 'bg-white/12' : 'bg-zinc-900/12'}`} />

          <div className="flex items-center gap-1 shrink-0">
            <span
              className={`inline-flex items-center gap-1 px-1.5 text-[10.5px] font-semibold whitespace-nowrap ${
                darkUi ? 'text-zinc-400' : 'text-zinc-500'
              }`}
            >
              <Waveform className="w-3.5 h-3.5 text-orange-600" weight="fill" />
              {tr('动作', 'Motion')}
            </span>
            {MOTION_PRESETS.map((mot) => {
              const active = activeMotion?.id === mot.id;
              return (
                <button
                  key={mot.id}
                  type="button"
                  onClick={() => handleTriggerMotion(mot.id)}
                  className={`rounded-lg px-2 py-1 text-[11px] font-medium transition active:scale-[0.97] cursor-pointer whitespace-nowrap ${
                    active ? 'bg-orange-600 text-white shadow-xs' : subtleBtn
                  }`}
                >
                  {motionLabel(mot.id)}
                </button>
              );
            })}
          </div>
        </div>

        <div className={`h-px w-full ${darkUi ? 'bg-white/8' : 'bg-zinc-900/8'}`} />

        {/* BOTTOM TIER: Tracking Modes + Mocap Pod + Hair Fit Adjuster + Stage Precision Controls */}
        <div className="flex items-center justify-between gap-2 overflow-x-auto studio-scroll">
          <div className="flex items-center gap-1.5 shrink-0">
            <div
              className={`flex items-center rounded-xl p-0.5 shrink-0 ${
                darkUi ? 'bg-white/[0.06]' : 'bg-zinc-900/[0.05]'
              }`}
            >
              {[
                { id: 'cursor' as const, label: tr('光标', 'Cursor'), icon: Cursor },
                { id: 'demo' as const, label: tr('演示', 'Demo'), icon: Sparkle },
                { id: 'webcam' as const, label: tr('面捕', 'Mocap'), icon: VideoCamera },
                { id: 'manual' as const, label: tr('手动', 'Manual'), icon: SlidersHorizontal },
              ].map((m) => {
                const Icon = m.icon;
                const active = settings.trackingMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleModeChange(m.id)}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition active:scale-[0.97] cursor-pointer whitespace-nowrap ${
                      active ? 'bg-orange-600 text-white shadow-xs' : subtleBtn
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" weight={active ? 'fill' : 'regular'} />
                    {m.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                setMocapPodOpen((v) => {
                  const next = !v;
                  if (next) setHairAdjustOpen(false);
                  return next;
                });
              }}
              title={tr('展开 / 收起本地面捕与音捕舱', 'Toggle Local Face & Audio Mocap Pod')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer shrink-0 whitespace-nowrap ${
                mocapPodOpen || telemetry.active || mocapSettings.audioLipSync || audioFilePlaying
                  ? 'bg-orange-600/15 text-orange-600 dark:text-orange-400'
                  : subtleBtn
              }`}
            >
              {mocapSettings.audioLipSync || audioFilePlaying ? (
                <Microphone className="w-3.5 h-3.5" weight="fill" />
              ) : (
                <VideoCamera className="w-3.5 h-3.5" />
              )}
              {tr('面捕舱', 'Mocap Pod')}
            </button>

            <button
              type="button"
              onClick={() => {
                setHairAdjustOpen((v) => {
                  const next = !v;
                  if (next) setMocapPodOpen(false);
                  return next;
                });
              }}
              title={tr('单独微调双马尾、前刘海、鬓发与呆毛的多角度关键形变位置与缩放', 'Fine-tune hair keyforms X/Y offset & scale')}
              className={`relative inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer shrink-0 whitespace-nowrap ${
                hairAdjustOpen
                  ? 'bg-orange-600 text-white shadow-xs'
                  : hasHairAdjustments
                  ? 'bg-orange-600/15 text-orange-600 dark:text-orange-400'
                  : subtleBtn
              }`}
            >
              <Scissors className="w-3.5 h-3.5" weight={hairAdjustOpen ? 'fill' : 'regular'} />
              {tr('头发微调', 'Hair Fit')}
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0 pr-0.5">
            {overlayClientCount > 0 && (
              <span
                title={tr('主网页动捕/表情正在同步驱动透明桌宠或 OBS 窗口', 'Single-cam live sync driving desktop pet / OBS overlay')}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/12 px-2 py-1 text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                {tr('单动捕联动中', 'Live Sync')}
              </span>
            )}
            <button
              type="button"
              onClick={() => setSettings((s) => ({ ...s, showMesh: !s.showMesh }))}
              title={tr('显示贴边艺术网格 (ArtMesh)', 'Toggle Alpha-Pruned ArtMesh Wireframe')}
              className={`p-1.5 rounded-lg transition cursor-pointer ${
                settings.showMesh ? 'bg-orange-600 text-white' : subtleBtn
              }`}
            >
              <GridFour className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setSettings((s) => ({ ...s, showDeformers: !s.showDeformers }))}
              title={tr('显示 4×4 曲面变形器与旋转变形器骨轴', 'Toggle 4×4 Warp & Rotation Deformer Overlay')}
              className={`p-1.5 rounded-lg transition cursor-pointer ${
                settings.showDeformers ? 'bg-sky-600 text-white' : subtleBtn
              }`}
            >
              <BoundingBox className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setSettings((s) => ({ ...s, editLandmarks: !s.editLandmarks }))}
              title={tr('校准头颈 / 五官支点', 'Calibrate Head & Facial Landmarks')}
              className={`p-1.5 rounded-lg transition cursor-pointer ${
                settings.editLandmarks ? 'bg-orange-600 text-white' : subtleBtn
              }`}
            >
              <Crosshair className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => stageRef.current?.resetCamera()}
              title={tr('按住左键自由拖动画布 · 滚轮丝滑缩放 · 点击一键居中复位', 'Hold left-click to pan · Scroll to zoom · Click to recenter')}
              className={`rounded-lg px-2 py-1 font-mono-num text-[11px] font-semibold transition cursor-pointer whitespace-nowrap ${subtleBtn}`}
            >
              {Math.round(zoom * 100)}%
            </button>

            <span className="font-mono-num text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400 px-1.5 whitespace-nowrap">
              {fps} FPS
            </span>
          </div>
        </div>
      </div>

      {/* TOAST BANNER */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={prefersReduced ? false : { opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReduced ? undefined : { opacity: 0, y: -10 }}
            transition={{ duration: 0.18 }}
            className="fixed top-[68px] left-1/2 -translate-x-1/2 z-50 rounded-xl bg-zinc-900/94 text-white border border-white/10 px-4 py-2 text-xs font-medium shadow-xl backdrop-blur-md whitespace-nowrap"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>

      {/* MODALS & DRAWERS */}
      <CreatorModal
        open={creatorOpen}
        hasApiKey={hasApiKey}
        onClose={() => setCreatorOpen(false)}
        onOpenSettings={() => setApiModalOpen(true)}
        onModelReady={(next) => void handleModelReady(next)}
        onImportFile={handleImportFile}
      />

      <ApiSettingsModal
        open={apiModalOpen}
        hasServerKey={hasServerKey}
        onClose={() => setApiModalOpen(false)}
        onSaved={() => void refreshHealth()}
      />

      <HistoryDrawer
        open={historyOpen}
        darkUi={darkUi}
        activeModelId={model.id}
        builtInPresets={visibleBuiltInPresets}
        hiddenBuiltInCount={hiddenBuiltInCount}
        records={historyRecords}
        onClose={() => setHistoryOpen(false)}
        onSelectBuiltIn={(preset) => {
          handleSwitchBuiltIn(preset);
          setHistoryOpen(false);
        }}
        onHideBuiltIn={(id) => void handleHideBuiltIn(id)}
        onRestoreBuiltIns={handleRestoreBuiltIns}
        onSelectRecord={async (id) => {
          const loaded = await loadHistoryModel(id);
          if (loaded) {
            setModel(applySavedHairAdjustments(loaded));
            setNoModelAvailable(false);
            setActiveModelId(loaded.id);
            setParams({ ...DEFAULT_RIG_PARAMS });
            setActiveExpression('normal');
            setHistoryOpen(false);
            showToast(`已载入「${loaded.name}」`);
          }
        }}
        onDeleteRecord={async (id) => {
          await deleteHistoryModel(id);
          await refreshHistory();
          if (model.id === id) {
            if (visibleBuiltInPresets[0]) {
              setModel(applySavedHairAdjustments(visibleBuiltInPresets[0]));
              setActiveModelId(visibleBuiltInPresets[0].id);
            } else {
              setModel(EMPTY_MODEL);
              setNoModelAvailable(true);
            }
          }
          showToast(tr('已删除该历史工程', 'Deleted saved character'));
        }}
      />
    </div>
  );
}
