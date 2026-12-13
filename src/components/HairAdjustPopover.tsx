import React, { useEffect, useState } from 'react';
import {
  ArrowCounterClockwise,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Diamond,
  Scissors,
  X,
} from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { KeyformOffset, KeyformSlot, RigPart } from '../types/rig';
import { useI18n } from '../i18n';

export interface PartTransformPatch {
  offsetX?: number;
  offsetY?: number;
  scale?: number;
  keyformOffsets?: Partial<Record<KeyformSlot, KeyformOffset>>;
}

export type HairKeyformMode = 'center' | KeyformSlot;

interface HairAdjustPopoverProps {
  open: boolean;
  darkUi: boolean;
  hairParts: RigPart[];
  onClose: () => void;
  onHighlightPart: (partId: string | null) => void;
  onPatchPart: (partId: string, patch: PartTransformPatch) => void;
  onSelectKeyformPose?: (slot: HairKeyformMode) => void;
  onResetPart: (partId: string) => void;
  onResetAllHair: () => void;
}

const SHORT_HAIR_NAME: Record<string, { zh: string; en: string }> = {
  twin_tail_r: { zh: '画左双马尾', en: 'Twin-Tail (L)' },
  twin_tail_l: { zh: '画右双马尾', en: 'Twin-Tail (R)' },
  front_hair: { zh: '前刘海', en: 'Front Bangs' },
  hair_side_r: { zh: '画左鬓发', en: 'Side Hair (L)' },
  hair_side_l: { zh: '画右鬓发', en: 'Side Hair (R)' },
  ahoge: { zh: '头顶呆毛', en: 'Ahoge' },
  back_hair: { zh: '后发层', en: 'Back Hair' },
};

const KEYFORM_SLOTS: Array<{ id: HairKeyformMode; label: string; labelEn: string }> = [
  { id: 'center', label: '正面 0°', labelEn: 'Center' },
  { id: 'left', label: '左 -30°', labelEn: 'Left' },
  { id: 'right', label: '右 +30°', labelEn: 'Right' },
  { id: 'up', label: '上 +30°', labelEn: 'Up' },
  { id: 'down', label: '下 -30°', labelEn: 'Down' },
];

export const HairAdjustPopover: React.FC<HairAdjustPopoverProps> = ({
  open,
  darkUi,
  hairParts,
  onClose,
  onHighlightPart,
  onPatchPart,
  onSelectKeyformPose,
  onResetPart,
  onResetAllHair,
}) => {
  const { isEn, tr } = useI18n();
  const prefersReduced = useReducedMotion();
  const [selectedId, setSelectedId] = useState<string>('');
  const [activeSlot, setActiveSlot] = useState<HairKeyformMode>('center');

  const getHairName = (p: RigPart) => {
    const entry = SHORT_HAIR_NAME[p.role];
    return entry ? (isEn ? entry.en : entry.zh) : p.name;
  };

  useEffect(() => {
    if (!open) {
      onHighlightPart(null);
      setActiveSlot('center');
      return;
    }
    if (hairParts.length > 0 && !hairParts.some((p) => p.id === selectedId)) {
      const preferred = hairParts.find((p) => p.role === 'twin_tail_r') || hairParts[0];
      setSelectedId(preferred.id);
    }
  }, [open, hairParts, selectedId, onHighlightPart]);

  const activePart = hairParts.find((p) => p.id === selectedId) || hairParts[0];

  const panelCls = darkUi ? 'studio-panel-dark text-zinc-100' : 'studio-panel-light text-zinc-900';
  const subCls = darkUi ? 'text-zinc-400' : 'text-zinc-500';
  const dividerCls = darkUi ? 'border-white/10' : 'border-zinc-900/10';
  const btnCls = darkUi
    ? 'border-white/12 bg-white/[0.05] text-zinc-200 hover:bg-white/12'
    : 'border-zinc-900/12 bg-zinc-900/[0.04] text-zinc-700 hover:bg-zinc-900/10';

  const currentSlotValues =
    activeSlot === 'center'
      ? {
          ox: activePart?.offsetX ?? 0,
          oy: activePart?.offsetY ?? 0,
          sc: activePart?.scale ?? 1,
        }
      : {
          ox: activePart?.keyformOffsets?.[activeSlot]?.offsetX ?? 0,
          oy: activePart?.keyformOffsets?.[activeSlot]?.offsetY ?? 0,
          sc: activePart?.keyformOffsets?.[activeSlot]?.scale ?? 1,
        };

  const { ox, oy, sc } = currentSlotValues;

  const commitSlotUpdate = (next: { offsetX?: number; offsetY?: number; scale?: number }) => {
    if (!activePart) return;
    if (activeSlot === 'center') {
      onPatchPart(activePart.id, next);
      return;
    }
    const existingKf = activePart.keyformOffsets || {};
    const prevSlot = existingKf[activeSlot] || {};
    onPatchPart(activePart.id, {
      keyformOffsets: {
        ...existingKf,
        [activeSlot]: {
          offsetX: next.offsetX ?? prevSlot.offsetX ?? 0,
          offsetY: next.offsetY ?? prevSlot.offsetY ?? 0,
          scale: next.scale ?? prevSlot.scale ?? 1,
        },
      },
    });
  };

  const nudge = (dx: number, dy: number) => {
    if (!activePart) return;
    commitSlotUpdate({
      offsetX: Math.max(-45, Math.min(45, Math.round((ox + dx) * 2) / 2)),
      offsetY: Math.max(-45, Math.min(45, Math.round((oy + dy) * 2) / 2)),
    });
  };

  const handleSelectSlot = (slot: HairKeyformMode) => {
    setActiveSlot(slot);
    onSelectKeyformPose?.(slot);
  };

  const hasSlotEdit = (p: RigPart, slot: HairKeyformMode) => {
    if (slot === 'center') {
      return (
        Math.abs(p.offsetX ?? 0) > 0.01 ||
        Math.abs(p.offsetY ?? 0) > 0.01 ||
        Math.abs((p.scale ?? 1) - 1) > 0.002
      );
    }
    const kf = p.keyformOffsets?.[slot];
    return Boolean(
      kf &&
        (Math.abs(kf.offsetX ?? 0) > 0.01 ||
          Math.abs(kf.offsetY ?? 0) > 0.01 ||
          Math.abs((kf.scale ?? 1) - 1) > 0.002)
    );
  };

  const isPartModified = (p: RigPart) =>
    KEYFORM_SLOTS.some((s) => hasSlotEdit(p, s.id));

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={prefersReduced ? false : { opacity: 0, y: 12, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={prefersReduced ? undefined : { opacity: 0, y: 12, scale: 0.97 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          className={`fixed left-4 top-[68px] z-30 w-[316px] rounded-2xl border overflow-hidden shadow-xl ${panelCls}`}
        >
          {/* Header */}
          <div className={`px-3.5 py-2.5 border-b flex items-center justify-between ${dividerCls}`}>
            <div className="flex items-center gap-1.5">
              <Scissors className="w-4 h-4 text-orange-600" weight="fill" />
              <span className="text-xs font-bold">
                {tr('头发微调 · 多角度关键形变', 'Hair Fit · Keyform Calibration')}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  onResetAllHair();
                  setActiveSlot('center');
                }}
                title={tr('复位全部头发微调', 'Reset all hair offsets')}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10.5px] font-medium cursor-pointer ${btnCls}`}
              >
                <ArrowCounterClockwise className="w-3 h-3" />
                {tr('全部归零', 'Reset All')}
              </button>
              <button
                type="button"
                onClick={onClose}
                className={`p-1 rounded-lg cursor-pointer ${darkUi ? 'hover:bg-white/10' : 'hover:bg-zinc-900/6'}`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="p-3 space-y-3">
            {/* Hair Layer Selector Chips */}
            <div className="flex flex-wrap gap-1.5">
              {hairParts.map((part) => {
                const isSel = activePart?.id === part.id;
                const modified = isPartModified(part);
                return (
                  <button
                    key={part.id}
                    type="button"
                    onClick={() => setSelectedId(part.id)}
                    onMouseEnter={() => onHighlightPart(part.id)}
                    onMouseLeave={() => onHighlightPart(null)}
                    className={`relative rounded-lg px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                      isSel
                        ? 'bg-orange-600 text-white shadow-xs'
                        : darkUi
                        ? 'bg-white/6 text-zinc-300 hover:bg-white/12'
                        : 'bg-zinc-900/5 text-zinc-700 hover:bg-zinc-900/10'
                    }`}
                  >
                    {getHairName(part)}
                    {modified && (
                      <span
                        className={`ml-1 inline-block w-1.5 h-1.5 rounded-full align-middle ${
                          isSel ? 'bg-white' : 'bg-orange-500'
                        }`}
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {activePart ? (
              <div className={`pt-2.5 border-t space-y-3 ${dividerCls}`}>
                {/* Live2D Keyform Angle Selector (Center / L / R / U / D -> 4 Corners Auto-Synthesized!) */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`inline-flex items-center gap-1 text-[10.5px] font-semibold ${subCls}`}>
                      <Diamond className="w-3 h-3 text-orange-500" weight="fill" />
                      {tr('关键形变节点 (Keyform)', 'Keyform Angle Node')}
                    </span>
                    <span className={`text-[9.5px] ${subCls}`}>
                      {tr('斜角四隅自动合成', '4 Corners Auto-Synth')}
                    </span>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {KEYFORM_SLOTS.map((slot) => {
                      const active = activeSlot === slot.id;
                      const edited = hasSlotEdit(activePart, slot.id);
                      return (
                        <button
                          key={slot.id}
                          type="button"
                          onClick={() => handleSelectSlot(slot.id)}
                          className={`relative rounded-lg py-1 px-1 text-[10px] font-semibold transition cursor-pointer whitespace-nowrap ${
                            active
                              ? 'bg-orange-600 text-white shadow-xs'
                              : darkUi
                              ? 'bg-white/6 text-zinc-300 hover:bg-white/12'
                              : 'bg-zinc-900/5 text-zinc-700 hover:bg-zinc-900/10'
                          }`}
                        >
                          {isEn ? slot.labelEn : slot.label}
                          {edited && (
                            <span
                              className={`absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full ${
                                active ? 'bg-white' : 'bg-orange-500'
                              }`}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 1px Precision D-Pad */}
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px]">
                    <div className="font-semibold">{getHairName(activePart)}</div>
                    <div className={`text-[10px] font-mono-num mt-0.5 ${subCls}`}>
                      X {ox >= 0 ? `+${ox.toFixed(1)}` : ox.toFixed(1)}px · Y{' '}
                      {oy >= 0 ? `+${oy.toFixed(1)}` : oy.toFixed(1)}px
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => nudge(-1, 0)}
                      title={tr('左移 1px', 'Nudge Left 1px')}
                      className={`p-1.5 rounded-lg border cursor-pointer active:scale-95 ${btnCls}`}
                    >
                      <ArrowLeft className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nudge(0, -1)}
                      title={tr('上移 1px', 'Nudge Up 1px')}
                      className={`p-1.5 rounded-lg border cursor-pointer active:scale-95 ${btnCls}`}
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nudge(0, 1)}
                      title={tr('下移 1px', 'Nudge Down 1px')}
                      className={`p-1.5 rounded-lg border cursor-pointer active:scale-95 ${btnCls}`}
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nudge(1, 0)}
                      title={tr('右移 1px', 'Nudge Right 1px')}
                      className={`p-1.5 rounded-lg border cursor-pointer active:scale-95 ${btnCls}`}
                    >
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {/* Sliders */}
                <div className="space-y-2.5">
                  <div>
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span>{tr('水平贴合 (X)', 'Horizontal Offset (X)')}</span>
                      <span className="font-mono-num text-[10.5px] font-semibold text-orange-600 dark:text-orange-400">
                        {ox >= 0 ? `+${ox.toFixed(1)}` : ox.toFixed(1)} px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={0.5}
                      value={ox}
                      onChange={(e) => commitSlotUpdate({ offsetX: parseFloat(e.target.value) })}
                      className="studio-slider w-full"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span>{tr('垂直贴合 (Y)', 'Vertical Offset (Y)')}</span>
                      <span className="font-mono-num text-[10.5px] font-semibold text-orange-600 dark:text-orange-400">
                        {oy >= 0 ? `+${oy.toFixed(1)}` : oy.toFixed(1)} px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={0.5}
                      value={oy}
                      onChange={(e) => commitSlotUpdate({ offsetY: parseFloat(e.target.value) })}
                      className="studio-slider w-full"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span>{tr('局部缩放', 'Local Scale')}</span>
                      <span className="font-mono-num text-[10.5px] font-semibold text-orange-600 dark:text-orange-400">
                        {Math.round(sc * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.85}
                      max={1.15}
                      step={0.01}
                      value={sc}
                      onChange={(e) => commitSlotUpdate({ scale: parseFloat(e.target.value) })}
                      className="studio-slider w-full"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className={`text-[10px] ${subCls}`}>
                    {tr('自动保存并实时同步至桌宠', 'Auto-saved & synced to desktop pet')}
                  </span>
                  <button
                    type="button"
                    onClick={() => onResetPart(activePart.id)}
                    className={`rounded-lg border px-2 py-1 text-[10.5px] font-medium cursor-pointer whitespace-nowrap shrink-0 ${btnCls}`}
                  >
                    {tr('重置此层', 'Reset Layer')}
                  </button>
                </div>
              </div>
            ) : (
              <div className={`text-xs py-4 text-center ${subCls}`}>
                {tr('当前角色没有可微调的独立头发图层', 'No separate hair layers available on this model')}
              </div>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
