import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  Cpu,
  Image as ImageIcon,
  KeyRound,
  Layers,
  Loader2,
  Sparkles,
  Square,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type { AvatarModel, RigPart } from '../types/rig';
import { CHARACTER_PROMPT_PRESETS } from '../engine/presets';
import { decomposeCharacterStreamApi, generateCharacterApi } from '../services/api';
import { postProcessDecomposedParts } from '../engine/partPostProcessor';
import { useI18n } from '../i18n';

interface CreatorModalProps {
  open: boolean;
  hasApiKey: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onModelReady: (model: AvatarModel) => void;
  onImportFile: (file: File) => Promise<void>;
}

type InputTab = 'upload' | 'generate';
type DecomposeMode = 'precision-face' | 'fast-layered';

/**
 * Downscales oversized uploads (> 1536px or > 1.8 MB) on a local canvas while preserving
 * full alpha transparency, keeping Worker request payloads compact and fast on Free tier.
 */
async function normalizeUploadedImageDataUrl(rawDataUrl: string, maxDim = 1536): Promise<string> {
  return await new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 0;
      const h = img.naturalHeight || 0;
      if (!w || !h) {
        resolve(rawDataUrl);
        return;
      }
      const needsResize = Math.max(w, h) > maxDim;
      const isHeavy = rawDataUrl.length > 1_800_000;
      if (!needsResize && !isHeavy) {
        resolve(rawDataUrl);
        return;
      }
      try {
        const scale = needsResize ? maxDim / Math.max(w, h) : 1;
        const tw = Math.max(1, Math.round(w * scale));
        const th = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, tw, th);

        // Quick corner + sample alpha check: preserve PNG alpha if transparent, otherwise compact JPEG
        const probe = document.createElement('canvas');
        probe.width = 32;
        probe.height = 32;
        const pctx = probe.getContext('2d');
        let hasAlpha = true;
        if (pctx) {
          pctx.drawImage(canvas, 0, 0, 32, 32);
          const d = pctx.getImageData(0, 0, 32, 32).data;
          hasAlpha = false;
          for (let i = 3; i < d.length; i += 4) {
            if (d[i] < 250) {
              hasAlpha = true;
              break;
            }
          }
        }
        const out = hasAlpha ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.92);
        resolve(out.length < rawDataUrl.length || needsResize ? out : rawDataUrl);
      } catch {
        resolve(rawDataUrl);
      }
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

export const CreatorModal: React.FC<CreatorModalProps> = ({
  open,
  hasApiKey,
  onClose,
  onOpenSettings,
  onModelReady,
  onImportFile,
}) => {
  const { tr } = useI18n();
  const [tab, setTab] = useState<InputTab>('upload');
  const [prompt, setPrompt] = useState(CHARACTER_PROMPT_PRESETS[0].prompt);
  const [characterName, setCharacterName] = useState('');
  const [aspectRatio, setAspectRatio] = useState<'3:4' | '1:1' | '2:3'>('3:4');
  const [imageSize, setImageSize] = useState<'1K' | '2K'>('1K');
  const [refImageUrl, setRefImageUrl] = useState<string | null>(null);

  const [sourceImageUrl, setSourceImageUrl] = useState<string | null>(null);
  const [sourceDims, setSourceDims] = useState<{ w: number; h: number }>({ w: 864, h: 1152 });
  const [removeBgFirst, setRemoveBgFirst] = useState(true);
  const [mode, setMode] = useState<DecomposeMode>('precision-face');

  const [isGenerating, setIsGenerating] = useState(false);
  const [isDecomposing, setIsDecomposing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ step: number; total: number; message: string } | null>(null);
  const [streamedParts, setStreamedParts] = useState<RigPart[]>([]);
  const [completedModel, setCompletedModel] = useState<AvatarModel | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const refFileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const inspectImage = useCallback((url: string) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 864;
      const h = img.naturalHeight || 1152;
      setSourceDims({ w, h });
      try {
        const c = document.createElement('canvas');
        c.width = 16;
        c.height = 16;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, 16, 16);
          const d = ctx.getImageData(0, 0, 16, 16).data;
          const corners = [0, 15, 15 * 16, 15 * 16 + 15];
          const transparentCorners = corners.filter((i) => d[i * 4 + 3] < 40).length;
          setRemoveBgFirst(transparentCorners < 3);
        }
      } catch {
        // ignore
      }
    };
    img.src = url;
  }, []);

  const handleFile = useCallback(
    (file: File) => {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.zip') || lower.endsWith('.psd')) {
        onImportFile(file)
          .then(() => onClose())
          .catch((err: any) => setErrorMsg(err?.message || '导入失败'));
        return;
      }
      if (!file.type.startsWith('image/')) {
        setErrorMsg('请上传 PNG / JPG / WebP 角色插画，或拖入 .zip / .psd 分层文件');
        return;
      }
      setErrorMsg(null);
      setCompletedModel(null);
      setStreamedParts([]);
      const reader = new FileReader();
      reader.onload = () => {
        const rawUrl = String(reader.result);
        void normalizeUploadedImageDataUrl(rawUrl).then((dataUrl) => {
          setSourceImageUrl(dataUrl);
          setCharacterName((curr) => curr || file.name.replace(/\.[^.]+$/, ''));
          inspectImage(dataUrl);
        });
      };
      reader.readAsDataURL(file);
    },
    [inspectImage, onClose, onImportFile]
  );

  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const f = items[i].getAsFile();
          if (f) {
            e.preventDefault();
            setTab('upload');
            handleFile(f);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, handleFile]);

  if (!open) return null;

  const handleGenerate = async () => {
    if (!hasApiKey) {
      setErrorMsg('请先配置 Google Gemini API Key（支持 gemini-nano-banana-3 v1beta）。');
      return;
    }
    setErrorMsg(null);
    setIsGenerating(true);
    setCompletedModel(null);
    setStreamedParts([]);
    try {
      const res = await generateCharacterApi({
        prompt: prompt.trim(),
        referenceImage: refImageUrl || undefined,
        aspectRatio,
        imageSize,
      });
      setSourceImageUrl(res.imageUrl);
      setRemoveBgFirst(false);
      if (!characterName) setCharacterName('NB3 定制角色');
      inspectImage(res.imageUrl);
    } catch (err: any) {
      setErrorMsg(err?.message || '生成立绘失败');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleStartDecompose = async () => {
    if (!sourceImageUrl) {
      setErrorMsg('请先上传角色插画或使用 Nano Banana 3 生成透明底立绘。');
      return;
    }
    if (!hasApiKey) {
      setErrorMsg('请先点击右上角「API 设置」填写 Google Gemini API Key。');
      return;
    }

    setErrorMsg(null);
    setIsDecomposing(true);
    setStreamedParts([]);
    setCompletedModel(null);

    const controller = new AbortController();
    abortRef.current = controller;

    // Normalize working canvas aspect proportionally around 864px width for snappy WebGL2 rendering
    const targetW = 864;
    const targetH = Math.max(512, Math.round((sourceDims.h / Math.max(1, sourceDims.w)) * targetW));

    try {
      const result = await decomposeCharacterStreamApi(
        {
          imageUrl: sourceImageUrl,
          mode,
          imageSize,
          removeBgFirst,
          width: targetW,
          height: targetH,
        },
        (ev) => {
          setProgress({ step: ev.step, total: ev.totalSteps, message: ev.message });
          if (ev.part) {
            setStreamedParts((prev) => [...prev.filter((p) => p.id !== ev.part!.id), ev.part!]);
          }
        },
        controller.signal
      );

      setProgress({
        step: 99,
        total: 100,
        message: '正在执行本地全分辨率配准、原画厚涂肤色/笔触保真还原、去溢色与眼口微层精分...',
      });

      const refinedParts = await postProcessDecomposedParts(
        result.cleanSourceUrl || sourceImageUrl,
        result.parts,
        result.landmarks,
        targetW,
        targetH
      );

      const model: AvatarModel = {
        id: `nb3-${Date.now()}`,
        name: characterName.trim() || 'NanoBanana3 高精角色',
        version: '1.0.0-nb3',
        sourceImageUrl: result.cleanSourceUrl || sourceImageUrl,
        width: targetW,
        height: targetH,
        parts: refinedParts,
        landmarks: result.landmarks,
        createdWith: 'nano-banana-3',
        createdAt: Date.now(),
        modelNote: `由 gemini-nano-banana-3 (${mode === 'precision-face' ? '高精面部全拆' : '极速原生分层'}) + 亚像素配准生成（共 ${refinedParts.length} 层）`,
      };

      setStreamedParts(refinedParts);
      setCompletedModel(model);
      setProgress({
        step: 100,
        total: 100,
        message: `全部完成！共生成 ${refinedParts.length} 个像素对齐高精 RGBA 图层，可直接进入实时面捕舞台。`,
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setErrorMsg('已手动中止拆件任务');
      } else {
        setErrorMsg(err?.message || '拆件失败');
      }
    } finally {
      abortRef.current = null;
      setIsDecomposing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-sm p-4">
      <div className="w-full max-w-5xl max-h-[90vh] rounded-2xl border border-slate-200 bg-slate-50 text-slate-900 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-orange-600 text-white flex items-center justify-center shadow-xs">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-bold flex items-center gap-2">
                {tr('Nano Banana 3 角色生成 & 高精面部自动拆件工坊', 'Nano Banana 3 Character Generator & Auto-Rigger')}
                <span className="rounded bg-orange-50 border border-orange-200 px-2 py-0.5 font-mono-num text-[10px] font-semibold text-orange-600">
                  gemini-nano-banana-3 · v1beta
                </span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {tr(
                  '官方 Gemini v1beta 透明通道 + 亚像素对齐 + 眼白/虹膜/高光/牙舌微层自动精分',
                  'Official Gemini v1beta alpha matting + sub-pixel alignment + eye/mouth micro-layer splitting'
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenSettings}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                hasApiKey
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                  : 'border-orange-300 bg-orange-50 text-orange-700'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              {hasApiKey ? tr('Gemini API 已就绪', 'Gemini API Ready') : tr('配置 Gemini Key', 'Set Gemini Key')}
            </button>
            <button
              type="button"
              onClick={() => {
                abortRef.current?.abort();
                onClose();
              }}
              className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto studio-scroll p-6 grid grid-cols-1 lg:grid-cols-[1.05fr_0.95fr] gap-6">
          <div className="space-y-5">
            {/* Step 1: Source */}
            <div>
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-xs font-bold flex items-center gap-1.5">
                  <span className="font-mono-num text-orange-500">01</span>
                  {tr('选择或生成角色立绘', 'Choose or Generate Character Art')}
                </span>
                <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5">
                  <button
                    type="button"
                    onClick={() => setTab('upload')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium cursor-pointer ${
                      tab === 'upload' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {tr('上传 / 粘贴', 'Upload / Paste')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('generate')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium cursor-pointer ${
                      tab === 'generate' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    {tr('NB3 生成 / IP 重绘', 'NB3 Generate')}
                  </button>
                </div>
              </div>

              {tab === 'upload' ? (
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer.files?.[0];
                    if (f) handleFile(f);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-xl border-2 border-dashed border-slate-300 hover:border-orange-500 bg-white p-6 text-center transition cursor-pointer"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,.zip,.psd"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) handleFile(f);
                    }}
                  />
                  <div className="w-11 h-11 mx-auto rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center mb-2.5">
                    <ImageIcon className="w-5 h-5" />
                  </div>
                  <p className="text-sm font-semibold">
                    {tr('拖拽立绘、点击上传，或直接粘贴图片', 'Drag art here, click to upload, or paste')}
                  </p>
                  <p className="text-xs text-slate-500 mt-1 flex items-center justify-center gap-1.5 flex-wrap">
                    <span>{tr('支持 PNG / JPG / WebP，也支持直接导入分层 .psd 与 .zip', 'Supports PNG / JPG / WebP, or layered .psd / .zip rigs')}</span>
                    <kbd className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono-num text-[10px] font-semibold text-slate-700">
                      <ClipboardPaste className="w-3 h-3 text-orange-600" />
                      Ctrl+V / ⌘V
                    </kbd>
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {CHARACTER_PROMPT_PRESETS.map((p) => (
                      <button
                        key={p.title}
                        type="button"
                        onClick={() => {
                          setPrompt(p.prompt);
                          setCharacterName(p.title);
                        }}
                        className="rounded-md border border-slate-200 bg-slate-50 hover:border-orange-400 hover:text-orange-600 px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                      >
                        {p.title}
                      </button>
                    ))}
                  </div>

                  <textarea
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    rows={4}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-relaxed focus:border-orange-500 focus:bg-white focus:outline-none resize-none"
                  />

                  {/* Optional IP reference upload */}
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <input
                      ref={refFileInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (!f) return;
                        const r = new FileReader();
                        r.onload = () => {
                          void normalizeUploadedImageDataUrl(String(r.result)).then((normalized) => {
                            setRefImageUrl(normalized);
                          });
                        };
                        r.readAsDataURL(f);
                      }}
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => refFileInputRef.current?.click()}
                        className="rounded-lg border border-slate-200 bg-slate-50 hover:border-orange-400 px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                      >
                        {refImageUrl ? tr('更换 IP 参考图', 'Change Reference') : tr('+ 附加 IP 参考图（可选）', '+ Attach Reference (Optional)')}
                      </button>
                      {refImageUrl && (
                        <button
                          type="button"
                          onClick={() => setRefImageUrl(null)}
                          className="text-[11px] text-rose-500 hover:underline cursor-pointer"
                        >
                          {tr('移除', 'Remove')}
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <select
                        value={aspectRatio}
                        onChange={(e) => setAspectRatio(e.target.value as '3:4' | '1:1' | '2:3')}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px]"
                      >
                        <option value="3:4">{tr('3:4 半身', '3:4 Bust')}</option>
                        <option value="2:3">{tr('2:3 长立绘', '2:3 Portrait')}</option>
                        <option value="1:1">{tr('1:1 头像', '1:1 Square')}</option>
                      </select>
                      <select
                        value={imageSize}
                        onChange={(e) => setImageSize(e.target.value as '1K' | '2K')}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px]"
                      >
                        <option value="1K">{tr('1K 极速', '1K Fast')}</option>
                        <option value="2K">{tr('2K 高清', '2K HD')}</option>
                      </select>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleGenerate}
                    disabled={isGenerating}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:opacity-50 py-2 text-xs font-semibold text-white cursor-pointer"
                  >
                    {isGenerating ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        {tr('Nano Banana 3 生成中...', 'Generating with Nano Banana 3...')}
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5" />
                        {tr('生成原生透明底立绘', 'Generate Transparent Character Art')}
                      </>
                    )}
                  </button>
                </div>
              )}

              <div className="mt-3 flex items-center gap-3">
                <input
                  type="text"
                  value={characterName}
                  onChange={(e) => setCharacterName(e.target.value)}
                  placeholder={tr('角色名称（可选）', 'Character Name (Optional)')}
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                />
                {sourceImageUrl && (
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={removeBgFirst}
                      onChange={(e) => setRemoveBgFirst(e.target.checked)}
                      className="accent-orange-600"
                    />
                    {tr('先用 NB3 透明抠图', 'Remove BG with NB3 first')}
                  </label>
                )}
              </div>
            </div>

            {/* Step 2: Dual Mode Selector */}
            <div>
              <span className="text-xs font-bold flex items-center gap-1.5 mb-2.5">
                <span className="font-mono-num text-orange-500">02</span>
                {tr('选择 Live2D 拆件精细度', 'Choose Live2D Layer Detail')}
              </span>
              <div className="grid grid-cols-1 gap-2">
                {[
                  {
                    id: 'precision-face' as const,
                    title: tr('高精面部全拆（24+ 商业级图层 · 推荐面捕）', 'Precision Full Rig (24+ Layers · Best for Mocap)'),
                    badge: tr('最高面部准确度', 'Highest Accuracy'),
                    desc: tr(
                      '逐层隔离独立双耳（反视差）、无五官纯净脸底、鼻尖、眼白蒙版/虹膜/果冻高光/上睫毛/微笑闭眼、口腔/牙/舌/张闭嘟嘴、左右独立眉、前后发与呆毛，彻底杜绝穿帮重影。',
                      'Isolates independent ears, clean featureless face base, sclera/iris/highlights/lashes/closed eyes, cavity/teeth/tongue/pout mouths, brows, and hair strands with zero ghosting.'
                    ),
                  },
                  {
                    id: 'fast-layered' as const,
                    title: tr('极速原生多层拆解（8~10 层 · 快速预览）', 'Fast Native Multi-Layer (8–10 Layers · Quick Preview)'),
                    badge: tr('极速省额度', 'Fast & Light'),
                    desc: tr(
                      '优先调用 Nano Banana 3 原生单次多层拆解分离宏观结构（保持无五官纯净脸底），再补齐左右独立眼睛、闭眼、双眉与口型差分。',
                      'Uses fast macro-layer decomposition for body/face/hair, then splits independent eyes, closed lids, brows, and mouth states.'
                    ),
                  },
                ].map((opt) => {
                  const sel = mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setMode(opt.id)}
                      className={`text-left rounded-xl border p-3 transition cursor-pointer ${
                        sel
                          ? 'border-orange-600 bg-orange-50/70 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold flex items-center gap-1.5">
                          <Cpu className={`w-3.5 h-3.5 ${sel ? 'text-orange-600' : 'text-slate-400'}`} />
                          {opt.title}
                        </span>
                        <span className="rounded bg-orange-100 text-orange-700 px-2 py-0.5 text-[10px] font-semibold">
                          {opt.badge}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {errorMsg && (
              <div className="rounded-xl border border-orange-300 bg-orange-50 p-3 flex items-start gap-2 text-xs text-orange-800">
                <AlertCircle className="w-4 h-4 text-orange-500 shrink-0 mt-0.5" />
                <div className="flex-1 break-words">{errorMsg}</div>
              </div>
            )}
          </div>

          {/* Right Preview Column */}
          <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-4 overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold">
                {streamedParts.length > 0
                  ? `${tr('已拆解 RGBA 部件', 'Decomposed RGBA Layers')} (${streamedParts.length})`
                  : tr('角色立绘预览', 'Character Preview')}
              </span>
              {progress && (
                <span className="font-mono-num text-[11px] font-semibold text-orange-600">
                  {progress.step}/{progress.total}
                </span>
              )}
            </div>

            {progress && (
              <div className="mb-3 rounded-lg border border-orange-200 bg-orange-50/70 p-2.5">
                <div className="flex items-center gap-2 text-xs text-orange-900">
                  {completedModel ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  ) : (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-orange-600 shrink-0" />
                  )}
                  <span className="truncate font-medium">{progress.message}</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-orange-100 mt-2 overflow-hidden">
                  <div
                    className="h-full bg-orange-600 transition-all duration-300"
                    style={{ width: `${Math.min(100, Math.round((progress.step / Math.max(1, progress.total)) * 100))}%` }}
                  />
                </div>
              </div>
            )}

            {streamedParts.length > 0 ? (
              <div className="flex-1 overflow-y-auto studio-scroll grid grid-cols-3 gap-2 pr-1">
                {streamedParts.map((part) => (
                  <div
                    key={part.id}
                    className="rounded-lg border border-slate-200 bg-slate-50 overflow-hidden flex flex-col"
                  >
                    <div className="aspect-square checker-thumb flex items-center justify-center p-1.5">
                      <img src={part.imageUrl} alt={part.name} className="w-full h-full object-contain" />
                    </div>
                    <div className="px-2 py-1 border-t border-slate-200 bg-white flex items-center justify-between">
                      <span className="text-[10.5px] font-medium truncate">{part.name}</span>
                      <span className="font-mono-num text-[9px] text-slate-400">Z{part.zIndex}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : sourceImageUrl ? (
              <div className="flex-1 checker-thumb rounded-lg border border-slate-200 flex items-center justify-center p-3 min-h-[280px]">
                <img src={sourceImageUrl} alt="立绘预览" className="max-h-[380px] max-w-full object-contain" />
              </div>
            ) : (
              <div className="flex-1 rounded-lg border border-dashed border-slate-200 bg-slate-50 flex flex-col items-center justify-center text-center p-6 min-h-[280px]">
                <Layers className="w-9 h-9 text-slate-300 mb-2" />
                <p className="text-xs text-slate-500">
                  {tr('上传插画或用 Nano Banana 3 生成角色后', 'Upload art or generate with Nano Banana 3')}
                  <br />
                  {tr('这里会实时流式展示每个透明 RGBA 图层', 'Transparent RGBA layers stream live here')}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-white border-t border-slate-200 flex items-center justify-between">
          <span className="text-[11px] text-slate-500">
            {tr(
              '拆件完成后将自动执行全分辨率对齐、原画厚涂笔触/腮红保真、去重影溢色与眼/口微层精分',
              'Auto-runs sub-pixel alignment, original-pixel fidelity transfer, de-fringe, and eye/mouth micro-splitting'
            )}
          </span>
          <div className="flex items-center gap-2">
            {isDecomposing && (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 text-rose-700 px-3.5 py-2 text-xs font-semibold cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                {tr('中止任务', 'Cancel')}
              </button>
            )}
            {completedModel ? (
              <button
                type="button"
                onClick={() => {
                  onModelReady(completedModel);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-5 py-2 text-xs font-semibold text-white shadow-xs cursor-pointer"
              >
                {tr('载入实时面捕舞台', 'Load into Live Stage')}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartDecompose}
                disabled={isDecomposing || !sourceImageUrl}
                className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:opacity-45 px-5 py-2 text-xs font-semibold text-white shadow-xs cursor-pointer"
              >
                {isDecomposing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {tr('正在拆解部件...', 'Decomposing Layers...')}
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    {tr('开始 Nano Banana 3 智能拆件', 'Start Nano Banana 3 Decomposition')}
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
