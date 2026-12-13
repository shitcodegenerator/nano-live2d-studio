import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowCounterClockwise,
  ArrowDown,
  ArrowUp,
  CaretDown,
  CaretRight,
  Crosshair,
  Cube,
  Eye,
  EyeSlash,
  SelectionInverse,
  SlidersHorizontal,
  Sparkle,
  Stack,
  Wind,
} from '@phosphor-icons/react';
import type {
  AvatarModel,
  BlinkRate,
  PartGroup,
  PhysicsOutputs,
  RigParams,
  RigPart,
  ViewerSettings,
} from '../types/rig';
import {
  DEFAULT_RIG_PARAMS,
  PHYSICS_STYLE_PRESETS,
} from '../engine/presets';
import { getPartDisplayName, useI18n } from '../i18n';

export type ToggleableSettingKey =
  | 'autoBlink'
  | 'autoBreath'
  | 'physicsEnabled'
  | 'glueEnabled'
  | 'clippingMasksEnabled'
  | 'dynamicDrawOrder'
  | 'showDeformers'
  | 'explodedView'
  | 'bangsShadow'
  | 'eyeThroughBangs';

interface RightInspectorProps {
  darkUi: boolean;
  model: AvatarModel;
  params: RigParams;
  dynamicZIds: string[];
  liveFrameRef: React.MutableRefObject<((params: RigParams, phys: PhysicsOutputs) => void) | null>;
  settings: ViewerSettings;
  highlightedPartId: string | null;
  hasApiKey: boolean;
  onParamChange: <K extends keyof RigParams>(key: K, value: RigParams[K]) => void;
  onBatchParamsChange: (patch: Partial<RigParams>) => void;
  onResetParams: () => void;
  onToggleSetting: (key: ToggleableSettingKey) => void;
  onBlinkRateChange: (rate: BlinkRate) => void;
  onTriggerBlinkNow: () => void;
  onSoloPartChange: (partId: string | null) => void;
  onTogglePartVisible: (partId: string) => void;
  onChangePartOpacity: (partId: string, opacity: number) => void;
  onChangePartClip: (partId: string, clipBy: string | undefined, invertMask?: boolean) => void;
  onMovePartZ: (partId: string, dir: 'up' | 'down') => void;
  onHighlightPart: (partId: string | null) => void;
  onRegeneratePart: (part: RigPart) => void;
}

type InspectorTab = 'params' | 'layers' | 'engine';

interface ParamTrackDef {
  key: keyof RigParams;
  label: string;
  labelEn: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
  /** Live2D Keyform snap diamond nodes along this parameter track. */
  keyforms?: number[];
}

interface PhysMeterDef {
  key: keyof PhysicsOutputs;
  label: string;
  labelEn: string;
  min: number;
  max: number;
}

const PARAM_GROUPS: Array<{ id: string; title: string; titleEn: string; defaultOpen?: boolean; items: ParamTrackDef[] }> = [
  {
    id: 'head',
    title: '头部 3D 姿态与四角合成',
    titleEn: 'Head 3D Pose & Corners',
    defaultOpen: true,
    items: [
      { key: 'angleX', label: '角度 X (左右转)', labelEn: 'Angle X (Yaw)', min: -30, max: 30, step: 0.5, unit: '°', keyforms: [-30, 0, 30] },
      { key: 'angleY', label: '角度 Y (上下抬)', labelEn: 'Angle Y (Pitch)', min: -30, max: 30, step: 0.5, unit: '°', keyforms: [-30, 0, 30] },
      { key: 'angleZ', label: '角度 Z (歪头轴)', labelEn: 'Angle Z (Roll)', min: -30, max: 30, step: 0.5, unit: '°', keyforms: [-30, 0, 30] },
    ],
  },
  {
    id: 'eyes',
    title: '眼部与视线',
    titleEn: 'Eyes & Gaze',
    defaultOpen: true,
    items: [
      { key: 'eyeLOpen', label: '左眼开合', labelEn: 'Left Eye Open', min: 0, max: 1.25, step: 0.01, keyforms: [0, 1, 1.25] },
      { key: 'eyeROpen', label: '右眼开合', labelEn: 'Right Eye Open', min: 0, max: 1.25, step: 0.01, keyforms: [0, 1, 1.25] },
      { key: 'eyeBallX', label: '视线水平 X', labelEn: 'Gaze X', min: -1, max: 1, step: 0.02, keyforms: [-1, 0, 1] },
      { key: 'eyeBallY', label: '视线垂直 Y', labelEn: 'Gaze Y', min: -1, max: 1, step: 0.02, keyforms: [-1, 0, 1] },
      { key: 'eyeLSmile', label: '左眼笑弧', labelEn: 'Left Eye Smile', min: 0, max: 1, step: 0.01 },
      { key: 'eyeRSmile', label: '右眼笑弧', labelEn: 'Right Eye Smile', min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'face',
    title: '眉眼微表情与口型',
    titleEn: 'Brows, Mouth & Cheeks',
    defaultOpen: true,
    items: [
      { key: 'mouthOpenY', label: '张口幅度', labelEn: 'Mouth Open', min: 0, max: 1, step: 0.01, keyforms: [0, 0.5, 1] },
      { key: 'mouthForm', label: '嘴角微笑', labelEn: 'Mouth Form', min: -1, max: 1, step: 0.02, keyforms: [-1, 0, 1] },
      { key: 'browLY', label: '左眉高度', labelEn: 'Left Brow Y', min: -1, max: 1, step: 0.02 },
      { key: 'browRY', label: '右眉高度', labelEn: 'Right Brow Y', min: -1, max: 1, step: 0.02 },
      { key: 'cheekPuff', label: '鼓腮变形', labelEn: 'Cheek Puff', min: 0, max: 1, step: 0.02 },
      { key: 'cheekBlush', label: '脸颊红晕', labelEn: 'Cheek Blush', min: 0, max: 1, step: 0.02 },
    ],
  },
  {
    id: 'advanced',
    title: '精细眉角与元音口型',
    titleEn: 'Advanced Brows & Vowels',
    defaultOpen: false,
    items: [
      { key: 'browLAngle', label: '左眉倾角', labelEn: 'Left Brow Angle', min: -1, max: 1, step: 0.02, keyforms: [-1, 0, 1] },
      { key: 'browRAngle', label: '右眉倾角', labelEn: 'Right Brow Angle', min: -1, max: 1, step: 0.02, keyforms: [-1, 0, 1] },
      { key: 'mouthFunnel', label: 'O 型圆嘴', labelEn: 'Mouth Funnel (O)', min: 0, max: 1, step: 0.02 },
      { key: 'mouthPucker', label: 'U 型嘟嘴', labelEn: 'Mouth Pucker (U)', min: 0, max: 1, step: 0.02 },
      { key: 'eyeSparkle', label: '瞳孔星芒高光', labelEn: 'Eye Sparkle', min: 0, max: 1, step: 0.02 },
    ],
  },
  {
    id: 'body',
    title: '身体、双臂与呼吸',
    titleEn: 'Body, Arms & Breathing',
    defaultOpen: true,
    items: [
      { key: 'bodyAngleX', label: '身体左右摆', labelEn: 'Body Yaw X', min: -15, max: 15, step: 0.5, unit: '°' },
      { key: 'bodyAngleY', label: '身体前后仰', labelEn: 'Body Pitch Y', min: -10, max: 10, step: 0.5, unit: '°' },
      { key: 'bodyAngleZ', label: '身体倾角', labelEn: 'Body Roll Z', min: -12, max: 12, step: 0.5, unit: '°' },
      { key: 'bodyPosY', label: '上下浮动 (Y)', labelEn: 'Vertical Float Y', min: -1, max: 1, step: 0.02 },
      { key: 'armL', label: '左臂摆动', labelEn: 'Left Arm Sway', min: -1, max: 1, step: 0.02 },
      { key: 'armR', label: '右臂摆动', labelEn: 'Right Arm Sway', min: -1, max: 1, step: 0.02 },
      { key: 'breath', label: '胸廓呼吸', labelEn: 'Breathing', min: 0, max: 1, step: 0.01 },
    ],
  },
];

const PHYS_METERS: PhysMeterDef[] = [
  { key: 'hairFront', label: '前发摆动', labelEn: 'Front Bangs', min: -1, max: 1 },
  { key: 'twinTailL2', label: '左双马尾惯性', labelEn: 'Left Twin-Tail', min: -1, max: 1 },
  { key: 'twinTailR2', label: '右双马尾惯性', labelEn: 'Right Twin-Tail', min: -1, max: 1 },
  { key: 'ahoge', label: '呆毛弹性', labelEn: 'Ahoge Spring', min: -1, max: 1 },
  { key: 'eyeJellyX', label: '瞳孔果冻', labelEn: 'Eye Jelly', min: -0.8, max: 0.8 },
];

const GROUP_FILTERS: Array<{ id: 'all' | PartGroup; label: string; labelEn: string }> = [
  { id: 'all', label: '全部', labelEn: 'All' },
  { id: 'face', label: '面部', labelEn: 'Face' },
  { id: 'head', label: '头耳', labelEn: 'Head' },
  { id: 'hair', label: '头发', labelEn: 'Hair' },
  { id: 'body', label: '身体', labelEn: 'Body' },
];

const CORNER_9_POINTS: Array<{ ax: number; ay: number; title: string; titleEn: string }> = [
  { ax: -30, ay: 30, title: '左上角合成', titleEn: 'Top-Left Corner' },
  { ax: 0, ay: 30, title: '正抬头', titleEn: 'Up' },
  { ax: 30, ay: 30, title: '右上角合成', titleEn: 'Top-Right Corner' },
  { ax: -30, ay: 0, title: '正左转', titleEn: 'Left' },
  { ax: 0, ay: 0, title: '正面居中', titleEn: 'Center' },
  { ax: 30, ay: 0, title: '正右转', titleEn: 'Right' },
  { ax: -30, ay: -30, title: '左下角合成', titleEn: 'Bottom-Left Corner' },
  { ax: 0, ay: -30, title: '正低头', titleEn: 'Down' },
  { ax: 30, ay: -30, title: '右下角合成', titleEn: 'Bottom-Right Corner' },
];

interface TrackDomRefs {
  fill: HTMLDivElement | null;
  thumb: HTMLDivElement | null;
  value: HTMLSpanElement | null;
}

function formatVal(val: number, unit?: string): string {
  if (unit === '°') return `${val >= 0 ? '+' : ''}${val.toFixed(1)}°`;
  return `${val.toFixed(2)}`;
}

function paintBarDom(dom: TrackDomRefs | undefined, val: number, min: number, max: number, unit?: string): void {
  if (!dom) return;
  const clamped = Math.max(min, Math.min(max, val));
  const norm = (clamped - min) / Math.max(1e-6, max - min);
  const isBipolar = min < 0 && max > 0;

  if (dom.fill) {
    if (isBipolar) {
      const zeroNorm = (0 - min) / (max - min);
      const start = Math.min(zeroNorm, norm);
      const width = Math.max(0.008, Math.abs(norm - zeroNorm));
      dom.fill.style.left = `${start * 100}%`;
      dom.fill.style.width = `${width * 100}%`;
    } else {
      dom.fill.style.left = '0%';
      dom.fill.style.width = `${Math.max(0, norm) * 100}%`;
    }
  }
  if (dom.thumb) {
    dom.thumb.style.left = `${norm * 100}%`;
  }
  if (dom.value) {
    dom.value.textContent = formatVal(clamped, unit);
  }
}

export const RightInspector: React.FC<RightInspectorProps> = ({
  darkUi,
  model,
  params,
  dynamicZIds,
  liveFrameRef,
  settings,
  highlightedPartId,
  hasApiKey,
  onParamChange,
  onBatchParamsChange,
  onResetParams,
  onToggleSetting,
  onBlinkRateChange,
  onTriggerBlinkNow,
  onSoloPartChange,
  onTogglePartVisible,
  onChangePartOpacity,
  onChangePartClip,
  onMovePartZ,
  onHighlightPart,
  onRegeneratePart,
}) => {
  const { locale, isEn, tr } = useI18n();
  const [tab, setTab] = useState<InspectorTab>('params');
  const [layerFilter, setLayerFilter] = useState<'all' | PartGroup>('all');
  const [expandedMaskPartId, setExpandedMaskPartId] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    head: true,
    eyes: true,
    face: true,
    advanced: false,
    body: true,
    physLive: true,
  });

  // Direct DOM refs updated at true 60 FPS with ZERO React re-renders
  const paramDomMap = useRef<Map<string, TrackDomRefs>>(new Map());
  const physDomMap = useRef<Map<string, TrackDomRefs>>(new Map());
  const xyDotRef = useRef<HTMLDivElement | null>(null);
  const draggingKeyRef = useRef<keyof RigParams | null>(null);
  const draggingXYRef = useRef(false);

  const registerParamRef = (key: string, field: keyof TrackDomRefs) => (el: any) => {
    const entry = paramDomMap.current.get(key) || { fill: null, thumb: null, value: null };
    entry[field] = el;
    paramDomMap.current.set(key, entry);
  };

  const registerPhysRef = (key: string, field: keyof TrackDomRefs) => (el: any) => {
    const entry = physDomMap.current.get(key) || { fill: null, thumb: null, value: null };
    entry[field] = el;
    physDomMap.current.set(key, entry);
  };

  // Subscribe to 60 FPS live WebGL2 frame stream -> animates all telemetry tracks & 3x3 XY Pad dot!
  useEffect(() => {
    liveFrameRef.current = (liveP: RigParams, livePhys: PhysicsOutputs) => {
      for (const group of PARAM_GROUPS) {
        for (const item of group.items) {
          if (draggingKeyRef.current === item.key) continue;
          paintBarDom(paramDomMap.current.get(item.key), liveP[item.key], item.min, item.max, item.unit);
        }
      }
      for (const m of PHYS_METERS) {
        paintBarDom(physDomMap.current.get(m.key), livePhys[m.key], m.min, m.max);
      }
      if (xyDotRef.current && !draggingXYRef.current) {
        const px = ((liveP.angleX + 30) / 60) * 80 + 10;
        const py = ((30 - liveP.angleY) / 60) * 76 + 12;
        xyDotRef.current.style.left = `${Math.max(6, Math.min(94, px))}%`;
        xyDotRef.current.style.top = `${Math.max(8, Math.min(92, py))}%`;
      }
    };
    return () => {
      liveFrameRef.current = null;
    };
  }, [liveFrameRef]);

  const scrubParam = (def: ParamTrackDef, el: HTMLDivElement, clientX: number) => {
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const raw = def.min + ratio * (def.max - def.min);
    const snapped = Math.round(raw / def.step) * def.step;
    const clamped = Math.max(def.min, Math.min(def.max, Number(snapped.toFixed(3))));
    paintBarDom(paramDomMap.current.get(def.key), clamped, def.min, def.max, def.unit);
    onParamChange(def.key, clamped as any);
  };

  const scrubXYPad = (el: HTMLDivElement, clientX: number, clientY: number) => {
    const rect = el.getBoundingClientRect();
    const rawRx = (clientX - rect.left) / Math.max(1, rect.width);
    const rawRy = (clientY - rect.top) / Math.max(1, rect.height);
    const rx = Math.max(0, Math.min(1, (rawRx - 0.1) / 0.8));
    const ry = Math.max(0, Math.min(1, (rawRy - 0.12) / 0.76));
    const angleX = Number(((rx * 2 - 1) * 30).toFixed(1));
    const angleY = Number(((1 - ry * 2) * 30).toFixed(1));
    if (xyDotRef.current) {
      xyDotRef.current.style.left = `${rx * 80 + 10}%`;
      xyDotRef.current.style.top = `${ry * 76 + 12}%`;
    }
    onBatchParamsChange({
      angleX,
      angleY,
      bodyAngleX: Number((angleX * 0.28).toFixed(1)),
      bodyAngleY: Number((angleY * 0.2).toFixed(1)),
    });
  };

  const panelCls = darkUi ? 'studio-panel-dark text-zinc-100' : 'studio-panel-light text-zinc-900';
  const subCls = darkUi ? 'text-zinc-400' : 'text-zinc-500';
  const dividerCls = darkUi ? 'border-white/8' : 'border-zinc-900/8';
  const trackBg = darkUi ? 'bg-white/10' : 'bg-zinc-900/10';
  const subCardCls = darkUi ? 'bg-white/[0.04] border-white/8' : 'bg-zinc-900/[0.03] border-zinc-900/8';

  const sortedParts = [...model.parts]
    .sort((a, b) => b.zIndex - a.zIndex)
    .filter((p) => (layerFilter === 'all' ? true : p.group === layerFilter));

  const dynamicZSet = new Set(dynamicZIds);

  return (
    <aside
      className={`fixed right-4 top-[68px] bottom-[106px] z-20 w-[284px] rounded-2xl border flex flex-col overflow-hidden pointer-events-auto transition-colors ${panelCls}`}
    >
      {/* 3-Tab Header */}
      <div className={`px-2.5 pt-2.5 pb-2 border-b ${dividerCls}`}>
        <div
          className={`grid grid-cols-3 gap-1 p-1 rounded-xl ${
            darkUi ? 'bg-white/[0.05]' : 'bg-zinc-900/[0.05]'
          }`}
        >
          {[
            { id: 'params' as const, label: tr('实时参数', 'Params'), icon: SlidersHorizontal },
            {
              id: 'layers' as const,
              label: `${tr('图层', 'Layers')} ${model.parts.length}`,
              icon: Stack,
              dot: Boolean(settings.soloPartId || settings.explodedView),
            },
            { id: 'engine' as const, label: tr('引擎', 'Engine'), icon: Wind },
          ].map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`relative inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[10.5px] font-semibold transition active:scale-[0.98] cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-orange-600 text-white shadow-xs'
                    : darkUi
                    ? 'text-zinc-300 hover:text-white'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" weight={active ? 'fill' : 'regular'} />
                {t.label}
                {t.dot && !active && (
                  <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-orange-500" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: LIVE 60FPS TELEMETRY BARS + 3x3 XY CORNER SYNTHESIS PAD + KEYFORM DIAMONDS */}
      {tab === 'params' && (
        <div className="flex-1 overflow-y-auto studio-scroll px-3 py-2.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className={`text-[10.5px] ${subCls}`}>
              {tr('60FPS 联动 · 点菱形吸附关键形变', '60FPS · Click ◇ for Keyforms')}
            </span>
            <button
              type="button"
              onClick={onResetParams}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10.5px] font-medium transition active:scale-[0.97] cursor-pointer ${
                darkUi
                  ? 'border-white/12 text-zinc-300 hover:bg-white/8'
                  : 'border-zinc-900/12 text-zinc-600 hover:bg-zinc-900/5'
              }`}
            >
              <ArrowCounterClockwise className="w-3 h-3" />
              {tr('重置', 'Reset')}
            </button>
          </div>

          {PARAM_GROUPS.map((group) => {
            const isOpen = openGroups[group.id] ?? group.defaultOpen ?? true;
            return (
              <div key={group.id} className={`pt-2 border-t ${dividerCls}`}>
                <button
                  type="button"
                  onClick={() => setOpenGroups((g) => ({ ...g, [group.id]: !isOpen }))}
                  className="w-full flex items-center justify-between py-0.5 text-[11.5px] font-semibold cursor-pointer"
                >
                  <span>{isEn ? group.titleEn : group.title}</span>
                  {isOpen ? (
                    <CaretDown className={`w-3.5 h-3.5 ${subCls}`} />
                  ) : (
                    <CaretRight className={`w-3.5 h-3.5 ${subCls}`} />
                  )}
                </button>

                {isOpen && (
                  <div className="mt-2 space-y-2.5">
                    {/* #08 Synthesize Corners: 3x3 Magnetic XY Pose Pad right inside Head 3D Pose */}
                    {group.id === 'head' && (
                      <div className={`rounded-xl border p-2 ${subCardCls}`}>
                        <div className="flex items-center justify-between text-[10px] mb-1.5">
                          <span className={`font-semibold ${subCls}`}>
                            {tr('九宫格视角盘 (四隅自动合成)', '3×3 XY Pad (Corner Synthesis)')}
                          </span>
                          <span className="font-mono-num text-[9.5px] text-orange-600 dark:text-orange-400">
                            XY ±30°
                          </span>
                        </div>
                        <div
                          role="application"
                          aria-label={tr('九宫格头部角度控制器', '3x3 Head Angle Pad')}
                          onPointerDown={(e) => {
                            const el = e.currentTarget;
                            el.setPointerCapture(e.pointerId);
                            draggingXYRef.current = true;
                            scrubXYPad(el, e.clientX, e.clientY);
                          }}
                          onPointerMove={(e) => {
                            if (!draggingXYRef.current) return;
                            scrubXYPad(e.currentTarget, e.clientX, e.clientY);
                          }}
                          onPointerUp={(e) => {
                            draggingXYRef.current = false;
                            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                              e.currentTarget.releasePointerCapture(e.pointerId);
                            }
                          }}
                          className={`relative h-[86px] w-full rounded-lg border cursor-crosshair select-none touch-none overflow-hidden ${
                            darkUi ? 'bg-zinc-950/60 border-white/10' : 'bg-white/75 border-zinc-900/10'
                          }`}
                        >
                          {/* Subtle center axes */}
                          <div className={`absolute inset-y-0 left-1/2 w-px ${darkUi ? 'bg-white/10' : 'bg-zinc-900/10'}`} />
                          <div className={`absolute inset-x-0 top-1/2 h-px ${darkUi ? 'bg-white/10' : 'bg-zinc-900/10'}`} />
                          {/* 9 clickable magnetic Keyform / Corner dots */}
                          {CORNER_9_POINTS.map((pt, idx) => {
                            const leftPct = ((pt.ax + 30) / 60) * 80 + 10;
                            const topPct = ((30 - pt.ay) / 60) * 76 + 12;
                            const isCorner = pt.ax !== 0 && pt.ay !== 0;
                            return (
                              <button
                                key={idx}
                                type="button"
                                title={isEn ? pt.titleEn : pt.title}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  onBatchParamsChange({
                                    angleX: pt.ax,
                                    angleY: pt.ay,
                                    bodyAngleX: Number((pt.ax * 0.28).toFixed(1)),
                                    bodyAngleY: Number((pt.ay * 0.2).toFixed(1)),
                                  });
                                }}
                                style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                                className={`absolute -translate-x-1/2 -translate-y-1/2 transition hover:scale-150 cursor-pointer ${
                                  isCorner
                                    ? 'w-2 h-2 rotate-45 rounded-[1px] border border-sky-500/75 bg-sky-500/20'
                                    : 'w-2 h-2 rounded-full bg-zinc-400/55 hover:bg-orange-500'
                                }`}
                              />
                            );
                          })}
                          {/* Live 60FPS indicator handle */}
                          <div
                            ref={xyDotRef}
                            className="absolute -translate-x-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-orange-600/90 border-2 border-white shadow-sm pointer-events-none"
                            style={{ left: '50%', top: '50%' }}
                          />
                        </div>
                      </div>
                    )}

                    {group.items.map((item) => {
                      const isBipolar = item.min < 0 && item.max > 0;
                      const zeroPct = isBipolar ? ((0 - item.min) / (item.max - item.min)) * 100 : 0;
                      const displayLabel = isEn ? item.labelEn : item.label;
                      return (
                        <div
                          key={item.key}
                          className="select-none group"
                          onDoubleClick={() => onParamChange(item.key, DEFAULT_RIG_PARAMS[item.key])}
                        >
                          <div className="flex items-center justify-between text-[11px] mb-1">
                            <span className={darkUi ? 'text-zinc-300' : 'text-zinc-700'}>{displayLabel}</span>
                            <span
                              ref={registerParamRef(item.key, 'value')}
                              className="font-mono-num text-[10.5px] font-semibold text-orange-600 dark:text-orange-400"
                            >
                              {formatVal(params[item.key], item.unit)}
                            </span>
                          </div>

                          {/* Interactive 60 FPS live telemetry bar */}
                          <div
                            role="slider"
                            aria-label={displayLabel}
                            aria-valuemin={item.min}
                            aria-valuemax={item.max}
                            aria-valuenow={params[item.key]}
                            tabIndex={0}
                            onPointerDown={(e) => {
                              const el = e.currentTarget;
                              el.setPointerCapture(e.pointerId);
                              draggingKeyRef.current = item.key;
                              scrubParam(item, el, e.clientX);
                            }}
                            onPointerMove={(e) => {
                              if (draggingKeyRef.current !== item.key) return;
                              scrubParam(item, e.currentTarget, e.clientX);
                            }}
                            onPointerUp={(e) => {
                              if (draggingKeyRef.current === item.key) {
                                draggingKeyRef.current = null;
                                if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                                  e.currentTarget.releasePointerCapture(e.pointerId);
                                }
                              }
                            }}
                            className="relative h-4 flex items-center cursor-ew-resize touch-none"
                          >
                            <div className={`relative w-full h-[5px] rounded-full overflow-hidden ${trackBg}`}>
                              {isBipolar && (
                                <div
                                  className={`absolute top-0 bottom-0 w-px ${
                                    darkUi ? 'bg-white/25' : 'bg-zinc-900/20'
                                  }`}
                                  style={{ left: `${zeroPct}%` }}
                                />
                              )}
                              <div
                                ref={registerParamRef(item.key, 'fill')}
                                className="absolute top-0 bottom-0 rounded-full bg-orange-600/85"
                                style={{ left: isBipolar ? `${zeroPct}%` : '0%', width: '0%' }}
                              />
                            </div>
                            {/* #07 Live2D Diamond Keyform Snap Nodes */}
                            {item.keyforms?.map((kfVal) => {
                              const kfPct = ((kfVal - item.min) / Math.max(1e-6, item.max - item.min)) * 100;
                              return (
                                <button
                                  key={kfVal}
                                  type="button"
                                  title={`${tr('吸附关键形变', 'Snap Keyform')}: ${formatVal(kfVal, item.unit)}`}
                                  onPointerDown={(e) => {
                                    e.stopPropagation();
                                    paintBarDom(paramDomMap.current.get(item.key), kfVal, item.min, item.max, item.unit);
                                    onParamChange(item.key, kfVal as any);
                                  }}
                                  style={{ left: `${kfPct}%` }}
                                  className={`absolute -bottom-0.5 -translate-x-1/2 w-[6px] h-[6px] rotate-45 border transition hover:scale-150 cursor-pointer ${
                                    darkUi
                                      ? 'border-sky-400/80 bg-zinc-900 hover:bg-sky-400'
                                      : 'border-sky-600/80 bg-white hover:bg-sky-500'
                                  }`}
                                />
                              );
                            })}
                            <div
                              ref={registerParamRef(item.key, 'thumb')}
                              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-orange-600 border-[1.5px] border-white shadow-xs transition-transform group-hover:scale-125 pointer-events-none"
                              style={{ left: `${((params[item.key] - item.min) / (item.max - item.min)) * 100}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {/* Live Secondary Physics Readout Bars */}
          <div className={`pt-2 border-t ${dividerCls}`}>
            <button
              type="button"
              onClick={() => setOpenGroups((g) => ({ ...g, physLive: !(g.physLive ?? true) }))}
              className="w-full flex items-center justify-between py-0.5 text-[11.5px] font-semibold cursor-pointer"
            >
              <span>{tr('物理惯性实时遥测', 'Live Physics Telemetry')}</span>
              {(openGroups.physLive ?? true) ? (
                <CaretDown className={`w-3.5 h-3.5 ${subCls}`} />
              ) : (
                <CaretRight className={`w-3.5 h-3.5 ${subCls}`} />
              )}
            </button>
            {(openGroups.physLive ?? true) && (
              <div className="mt-2 space-y-2 pb-1">
                {PHYS_METERS.map((m) => (
                  <div key={m.key} className="select-none">
                    <div className="flex items-center justify-between text-[10.5px] mb-1">
                      <span className={subCls}>{isEn ? m.labelEn : m.label}</span>
                      <span
                        ref={registerPhysRef(m.key, 'value')}
                        className={`font-mono-num text-[10px] ${subCls}`}
                      >
                        0.00
                      </span>
                    </div>
                    <div className={`relative w-full h-[3.5px] rounded-full overflow-hidden ${trackBg}`}>
                      <div
                        className={`absolute top-0 bottom-0 left-1/2 w-px ${
                          darkUi ? 'bg-white/20' : 'bg-zinc-900/18'
                        }`}
                      />
                      <div
                        ref={registerPhysRef(m.key, 'fill')}
                        className="absolute top-0 bottom-0 rounded-full bg-orange-500/75"
                        style={{ left: '50%', width: '0%' }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: LAYER STACK (#01 Exploded, #02 Solo Inpaint Inspect, #11 Clipping Mask Bind, #12 Dynamic Z Badge) */}
      {tab === 'layers' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className={`px-3 py-2 border-b ${dividerCls} space-y-1.5`}>
            <div className="flex items-center justify-between gap-1.5">
              <button
                type="button"
                onClick={() => onToggleSetting('explodedView')}
                className={`flex-1 inline-flex items-center justify-center gap-1 rounded-lg border py-1 text-[10.5px] font-semibold transition cursor-pointer ${
                  settings.explodedView
                    ? 'bg-orange-600 border-orange-600 text-white'
                    : darkUi
                    ? 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/10'
                    : 'border-zinc-900/10 bg-zinc-900/4 text-zinc-700 hover:bg-zinc-900/8'
                }`}
              >
                <Cube className="w-3.5 h-3.5" weight={settings.explodedView ? 'fill' : 'regular'} />
                {tr('爆炸分层视图', 'Exploded View')}
              </button>
              {settings.soloPartId && (
                <button
                  type="button"
                  onClick={() => onSoloPartChange(null)}
                  className="rounded-lg bg-sky-600 text-white px-2 py-1 text-[10.5px] font-semibold cursor-pointer whitespace-nowrap"
                >
                  {tr('退出独显', 'Exit Solo')}
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              {GROUP_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setLayerFilter(f.id)}
                  className={`rounded-lg px-2 py-0.5 text-[10.5px] font-medium transition cursor-pointer ${
                    layerFilter === f.id
                      ? 'bg-orange-600 text-white'
                      : darkUi
                      ? 'bg-white/6 text-zinc-300 hover:bg-white/12'
                      : 'bg-zinc-900/5 text-zinc-600 hover:bg-zinc-900/10'
                  }`}
                >
                  {isEn ? f.labelEn : f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto studio-scroll p-2.5 space-y-1.5">
            {sortedParts.map((part) => {
              const isHi = highlightedPartId === part.id;
              const isSolo = settings.soloPartId === part.id;
              const isDynZ = dynamicZSet.has(part.id);
              const isMaskOpen = expandedMaskPartId === part.id;
              const partName = getPartDisplayName(part.role, part.name, locale);
              return (
                <div
                  key={part.id}
                  onMouseEnter={() => onHighlightPart(part.id)}
                  onMouseLeave={() => onHighlightPart(null)}
                  className={`rounded-xl border p-2 transition ${
                    isSolo
                      ? 'border-sky-500/80 bg-sky-500/10'
                      : isHi
                      ? 'border-orange-500/70 bg-orange-500/10'
                      : subCardCls
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg checker-thumb border border-zinc-500/15 overflow-hidden shrink-0 flex items-center justify-center">
                      <img src={part.imageUrl} alt={partName} className="w-full h-full object-contain" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="text-[11px] font-semibold truncate">{partName}</span>
                        {isDynZ && (
                          <span className="px-1 py-0.2 rounded bg-orange-500/20 text-orange-600 dark:text-orange-300 text-[8.5px] font-bold shrink-0">
                            {tr('动态Z', 'DynZ')}
                          </span>
                        )}
                      </div>
                      <div className={`text-[9.5px] font-mono-num ${subCls}`}>
                        Z{part.zIndex} · {Math.round(part.bounds.w)}×{Math.round(part.bounds.h)}
                        {part.clipBy ? (part.invertMask ? tr(' · 反蒙版', ' · InvMask') : tr(' · 蒙版', ' · Mask')) : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      title={tr('单层独显（检查遮挡补全/透明边缘）', 'Solo layer (inspect inpainting)')}
                      onClick={() => onSoloPartChange(isSolo ? null : part.id)}
                      className={`p-1 rounded-lg cursor-pointer ${
                        isSolo
                          ? 'bg-sky-600 text-white'
                          : darkUi
                          ? 'text-zinc-400 hover:bg-white/10 hover:text-zinc-100'
                          : 'text-zinc-500 hover:bg-zinc-900/8 hover:text-zinc-900'
                      }`}
                    >
                      <Crosshair className="w-3.5 h-3.5" weight={isSolo ? 'fill' : 'regular'} />
                    </button>
                    <button
                      type="button"
                      title={part.visible ? tr('隐藏图层', 'Hide Layer') : tr('显示图层', 'Show Layer')}
                      onClick={() => onTogglePartVisible(part.id)}
                      className={`p-1 rounded-lg cursor-pointer ${
                        part.visible
                          ? darkUi
                            ? 'text-zinc-200 hover:bg-white/10'
                            : 'text-zinc-700 hover:bg-zinc-900/8'
                          : 'text-zinc-400 opacity-50'
                      }`}
                    >
                      {part.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeSlash className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  <div className="mt-1.5 flex items-center gap-1">
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={part.opacity}
                      onChange={(e) => onChangePartOpacity(part.id, parseFloat(e.target.value))}
                      className="studio-slider flex-1"
                    />
                    <button
                      type="button"
                      title={tr('绑定/切换裁剪蒙版 (Clipping Mask)', 'Configure Clipping Mask')}
                      onClick={() => setExpandedMaskPartId(isMaskOpen ? null : part.id)}
                      className={`p-1 rounded-lg border cursor-pointer ${
                        part.clipBy
                          ? 'border-sky-500/45 text-sky-600 dark:text-sky-400 bg-sky-500/10'
                          : darkUi
                          ? 'border-white/10 hover:bg-white/10'
                          : 'border-zinc-900/10 hover:bg-zinc-900/6'
                      }`}
                    >
                      <SelectionInverse className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      title={tr('上移图层', 'Move Layer Up')}
                      onClick={() => onMovePartZ(part.id, 'up')}
                      className={`p-1 rounded-lg border cursor-pointer ${
                        darkUi ? 'border-white/10 hover:bg-white/10' : 'border-zinc-900/10 hover:bg-zinc-900/6'
                      }`}
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      title={tr('下移图层', 'Move Layer Down')}
                      onClick={() => onMovePartZ(part.id, 'down')}
                      className={`p-1 rounded-lg border cursor-pointer ${
                        darkUi ? 'border-white/10 hover:bg-white/10' : 'border-zinc-900/10 hover:bg-zinc-900/6'
                      }`}
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    {hasApiKey && model.sourceImageUrl && (
                      <button
                        type="button"
                        title={tr('用 Nano Banana 3 单件重绘此层', 'Regenerate layer with Nano Banana 3')}
                        onClick={() => onRegeneratePart(part)}
                        className="p-1 rounded-lg border border-orange-500/35 text-orange-600 dark:text-orange-400 hover:bg-orange-500/12 cursor-pointer"
                      >
                        <Sparkle className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {/* Inline Clipping Mask Editor (#11) */}
                  {isMaskOpen && (
                    <div className={`mt-2 pt-2 border-t flex items-center gap-1.5 text-[10px] ${dividerCls}`}>
                      <select
                        value={part.clipBy || ''}
                        onChange={(e) => onChangePartClip(part.id, e.target.value || undefined, part.invertMask)}
                        className={`flex-1 rounded-lg border px-1.5 py-1 text-[10px] outline-none ${
                          darkUi ? 'bg-zinc-900 border-white/12 text-zinc-100' : 'bg-white border-zinc-900/15 text-zinc-800'
                        }`}
                      >
                        <option value="">{tr('无裁剪蒙版', 'No Clipping Mask')}</option>
                        {model.parts
                          .filter((other) => other.id !== part.id)
                          .map((other) => (
                            <option key={other.id} value={other.id}>
                              {tr('裁切至: ', 'Clip to: ')}
                              {getPartDisplayName(other.role, other.name, locale)}
                            </option>
                          ))}
                      </select>
                      {part.clipBy && (
                        <button
                          type="button"
                          onClick={() => onChangePartClip(part.id, part.clipBy, !part.invertMask)}
                          className={`rounded-lg border px-2 py-1 text-[10px] font-semibold cursor-pointer whitespace-nowrap ${
                            part.invertMask
                              ? 'bg-sky-600 border-sky-600 text-white'
                              : darkUi
                              ? 'border-white/12 text-zinc-300'
                              : 'border-zinc-900/12 text-zinc-600'
                          }`}
                        >
                          {tr('反选', 'Invert')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 4: LIVE2D ENGINE & PHYSICS (#04/#05/#09/#10/#11/#12/#13) */}
      {tab === 'engine' && (
        <div className="flex-1 overflow-y-auto studio-scroll p-3 space-y-3">
          <div className="space-y-1.5">
            <div className={`text-[10.5px] font-semibold ${subCls}`}>
              {tr('Live2D 核心渲染管线（支持实时开关对比）', 'Live2D Core Pipeline (Live A/B Toggles)')}
            </div>
            {[
              { key: 'glueEnabled' as const, label: tr('胶水接缝缝合 (Glue)', 'Seam Glue Welding') },
              { key: 'clippingMasksEnabled' as const, label: tr('裁剪蒙版 (Clipping Mask)', 'Clipping Masks (Stencil)') },
              { key: 'dynamicDrawOrder' as const, label: tr('动态描画顺 (Dynamic Draw Order)', 'Dynamic Draw Order') },
              { key: 'showDeformers' as const, label: tr('曲面与旋转变形器视图', 'Warp & Rotation Deformers') },
              { key: 'bangsShadow' as const, label: tr('刘海动态投影 (Stencil)', 'Bangs Cast Shadow') },
              { key: 'eyeThroughBangs' as const, label: tr('透刘海眉眼叠层', 'Eyes Through Bangs') },
              { key: 'physicsEnabled' as const, label: tr('多段摆锤与果冻物理', 'Pendulum & Eye-Jelly Physics') },
              { key: 'autoBreath' as const, label: tr('有机待机呼吸与微摆', 'Organic Idle & Breathing') },
              { key: 'autoBlink' as const, label: tr('自然不对称自动眨眼', 'Natural Auto-Blink') },
            ].map((item) => {
              const on = settings[item.key];
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onToggleSetting(item.key)}
                  className={`w-full flex items-center justify-between rounded-xl border px-3 py-1.5 text-[11px] font-medium transition cursor-pointer ${subCardCls}`}
                >
                  <span>{item.label}</span>
                  <span
                    className={`w-8 h-4.5 rounded-full p-0.5 transition-colors flex items-center shrink-0 ${
                      on ? 'bg-orange-600 justify-end' : darkUi ? 'bg-zinc-700 justify-start' : 'bg-zinc-300 justify-start'
                    }`}
                  >
                    <span className="w-3.5 h-3.5 rounded-full bg-white shadow-xs" />
                  </span>
                </button>
              );
            })}
          </div>

          {/* #13 Auto-Blink Rate & Instant Blink Test */}
          <div className={`pt-2.5 border-t ${dividerCls} space-y-1.5`}>
            <div className="flex items-center justify-between">
              <span className={`text-[10.5px] font-semibold ${subCls}`}>
                {tr('眨眼频率与测试', 'Blink Cadence & Test')}
              </span>
              <button
                type="button"
                onClick={onTriggerBlinkNow}
                className="rounded-lg bg-orange-600/15 text-orange-600 dark:text-orange-400 hover:bg-orange-600/25 px-2 py-0.5 text-[10px] font-semibold cursor-pointer"
              >
                {tr('立刻眨眼', 'Blink Now')}
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: 'calm', zh: '安静', en: 'Calm' },
                  { id: 'normal', zh: '标准', en: 'Normal' },
                  { id: 'lively', zh: '活泼', en: 'Lively' },
                ] as const
              ).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => onBlinkRateChange(r.id)}
                  className={`rounded-lg py-1 text-[10.5px] font-semibold transition cursor-pointer ${
                    settings.blinkRate === r.id
                      ? 'bg-orange-600 text-white'
                      : darkUi
                      ? 'bg-white/6 text-zinc-300 hover:bg-white/12'
                      : 'bg-zinc-900/5 text-zinc-600 hover:bg-zinc-900/10'
                  }`}
                >
                  {isEn ? r.en : r.zh}
                </button>
              ))}
            </div>
          </div>

          {/* #09 Physics Style Presets + Sliders */}
          <div className={`pt-2.5 border-t ${dividerCls} space-y-2.5`}>
            <div>
              <div className={`text-[10.5px] font-semibold mb-1.5 ${subCls}`}>
                {tr('物理手感预设', 'Physics Style Presets')}
              </div>
              <div className="grid grid-cols-4 gap-1">
                {PHYSICS_STYLE_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onBatchParamsChange(preset.values)}
                    className={`rounded-lg border py-1 text-[10px] font-semibold transition cursor-pointer ${
                      Math.abs(params.physicsStrength - preset.values.physicsStrength) < 0.04 &&
                      Math.abs(params.hairStiffness - preset.values.hairStiffness) < 0.04
                        ? 'border-orange-500 bg-orange-600/15 text-orange-600 dark:text-orange-300'
                        : subCardCls
                    }`}
                  >
                    {isEn ? preset.labelEn : preset.label}
                  </button>
                ))}
              </div>
            </div>

            {[
              { key: 'physicsStrength' as const, label: tr('物理惯性强度', 'Physics Strength'), min: 0, max: 2, step: 0.05 },
              { key: 'hairStiffness' as const, label: tr('发丝回弹刚度', 'Hair Stiffness'), min: 0.4, max: 1.8, step: 0.05 },
              { key: 'airDamping' as const, label: tr('空气阻尼系数', 'Air Damping'), min: 0.4, max: 1.5, step: 0.05 },
              { key: 'eyeJellyStrength' as const, label: tr('瞳孔高光果冻感', 'Eye-Jelly Recoil'), min: 0, max: 2, step: 0.05 },
              { key: 'wind' as const, label: tr('棚内风力', 'Studio Wind'), min: 0, max: 2, step: 0.05 },
            ].map((s) => (
              <div key={s.key}>
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span>{s.label}</span>
                  <span className="font-mono-num text-[10.5px] font-semibold text-orange-600 dark:text-orange-400">
                    {params[s.key].toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  value={params[s.key]}
                  onChange={(e) => onParamChange(s.key, parseFloat(e.target.value))}
                  className="studio-slider w-full"
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
};
