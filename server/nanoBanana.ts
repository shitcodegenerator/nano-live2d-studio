import type { AvatarLandmarks, PartGroup, PartRole, RigPart } from '../src/types/rig.js';

export const DEFAULT_IMAGE_MODEL = 'gemini-nano-banana-3';
export const DEFAULT_VISION_MODEL = 'gemini-4-hydrogen';

const GEMINI_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

export interface GeminiConfig {
  apiKey: string;
  imageModel?: string;
  visionModel?: string;
}

export interface GenerateCharacterRequest {
  prompt: string;
  referenceImage?: string;
  aspectRatio?: '3:4' | '1:1' | '2:3';
  imageSize?: '1K' | '2K';
}

export type DecomposeMode = 'precision-face' | 'fast-layered';

export interface DecomposeOptions {
  mode: DecomposeMode;
  imageSize?: '1K' | '2K';
  aspectRatio?: '3:4' | '1:1' | '2:3' | '4:5';
  width?: number;
  height?: number;
  /** When false (used by Cloudflare Workers SSE), parts are streamed and NOT retained in memory for the final summary. */
  retainPartsInReturn?: boolean;
  /** Concurrency for batch extraction (default 2 to avoid Gemini RPM 429 bursts). */
  concurrency?: number;
  signal?: AbortSignal;
}

export interface DecomposePartStepMeta {
  id: string;
  role: PartRole;
  name: string;
  zIndex: number;
}

export interface DecomposeStepPlan {
  mode: DecomposeMode;
  tryNative4Layer: boolean;
  macroRoles: PartRole[];
  specs: DecomposePartStepMeta[];
}

export type GeminiErrorCode =
  | 'auth'
  | 'billing'
  | 'permission'
  | 'paid_tier_required'
  | 'rate_limit'
  | 'bad_request'
  | 'upstream_transient'
  | 'timeout'
  | 'aborted'
  | 'unknown';

export interface GeminiErrorMeta {
  error: string;
  status: number;
  code: GeminiErrorCode;
  retryable: boolean;
  fatal: boolean;
}

export class GeminiApiError extends Error {
  status: number;
  code: GeminiErrorCode;
  retryable: boolean;
  fatal: boolean;

  constructor(
    message: string,
    opts: { status: number; code: GeminiErrorCode; retryable: boolean; fatal: boolean }
  ) {
    super(message);
    this.name = 'GeminiApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.retryable = opts.retryable;
    this.fatal = opts.fatal;
  }
}

export interface ProgressCallback {
  (event: {
    step: number;
    totalSteps: number;
    stage: string;
    message: string;
    part?: RigPart;
    landmarks?: AvatarLandmarks;
    done?: boolean;
  }): void;
}

interface ExtractedImage {
  data: string; // raw base64
  mimeType: string;
}

export function resolveModels(cfg: GeminiConfig): { imageModel: string; visionModel: string } {
  return {
    imageModel: cfg.imageModel?.trim() || DEFAULT_IMAGE_MODEL,
    visionModel: cfg.visionModel?.trim() || DEFAULT_VISION_MODEL,
  };
}

function createAbortError(message = '任务已中止'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isAbortErr(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as any).name === 'AbortError');
}

function stripDataUrl(input: string): { data: string; mimeType: string } {
  const trimmed = (input || '').trim();
  const match = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  if (!trimmed || trimmed.startsWith('/') || /^https?:\/\//i.test(trimmed)) {
    throw new GeminiApiError(
      '源图像格式无效：服务端仅接受 Base64 Data URL，请刷新页面或重新上传图片。',
      { status: 400, code: 'bad_request', retryable: false, fatal: true }
    );
  }
  return { mimeType: 'image/png', data: trimmed };
}

function toDataUrl(base64: string, mimeType = 'image/png'): string {
  return `data:${mimeType};base64,${base64}`;
}

function extractRawErrorText(rawBody: string): { message: string; statusText?: string } {
  const trimmed = rawBody.trim();
  if (trimmed.startsWith('{') || trimmed.includes('{"error":')) {
    try {
      const start = trimmed.indexOf('{');
      const parsed = JSON.parse(trimmed.slice(start));
      const inner = parsed?.error?.message || parsed?.message || parsed?.error?.status;
      const statusText = parsed?.error?.status;
      if (typeof inner === 'string' && inner.trim()) {
        return { message: inner.trim(), statusText: typeof statusText === 'string' ? statusText : undefined };
      }
    } catch {
      // fall through
    }
  }
  return { message: trimmed };
}

function classifyHttpError(httpStatus: number, rawBody: string, modelName?: string): GeminiApiError {
  const { message: extracted, statusText } = extractRawErrorText(rawBody);
  const combined = `${statusText || ''} ${extracted}`.trim();
  const shortDetail = extracted.length > 260 ? `${extracted.slice(0, 250)}...` : extracted;

  if (httpStatus === 401 || /API_KEY_INVALID|UNAUTHENTICATED|API key not valid/i.test(combined)) {
    return new GeminiApiError(
      `[401] Gemini API Key 无效或未授权，请检查 Google AI Studio 密钥是否正确。${shortDetail ? ` (${shortDetail})` : ''}`,
      { status: 401, code: 'auth', retryable: false, fatal: true }
    );
  }

  if (httpStatus === 402 || /BILLING_DISABLED|payment required|billing account/i.test(combined)) {
    return new GeminiApiError(
      `[402] 当前 Google 账号未开通计费或账单余额不足，无法调用 ${modelName || DEFAULT_IMAGE_MODEL}。`,
      { status: 402, code: 'billing', retryable: false, fatal: true }
    );
  }

  if (httpStatus === 403 || /PERMISSION_DENIED/i.test(combined)) {
    return new GeminiApiError(
      `[403] 当前 API Key 无权访问 ${modelName || DEFAULT_IMAGE_MODEL}（请确认已开通计费且所在地区支持）。${shortDetail ? ` (${shortDetail})` : ''}`,
      { status: 403, code: 'permission', retryable: false, fatal: true }
    );
  }

  if (httpStatus === 429 || /RESOURCE_EXHAUSTED/i.test(combined)) {
    // Detect permanent zero-quota / Free Tier rejection vs transient RPM rate limits
    const isZeroQuota =
      /limit:\s*0\b|free_?tier|FreeTier|paid.?tier|not available on the free|billing.*required|quota exceeded.*limit.*0/i.test(
        combined
      );
    if (isZeroQuota) {
      return new GeminiApiError(
        `[429] 当前 API Key 属于免费层或 ${modelName || DEFAULT_IMAGE_MODEL} 配额为 0：Nano Banana 3 仅支持已绑定计费的 Paid Tier Key，请在 Google AI Studio 开通计费后再试。`,
        { status: 429, code: 'paid_tier_required', retryable: false, fatal: true }
      );
    }
    return new GeminiApiError(
      `[429] Gemini API 触发速率限制 (RPM/TPM)，正在自动退避重试。${shortDetail ? ` (${shortDetail})` : ''}`,
      { status: 429, code: 'rate_limit', retryable: true, fatal: false }
    );
  }

  if (httpStatus === 400 || /INVALID_ARGUMENT/i.test(combined)) {
    return new GeminiApiError(
      `[400] 请求参数被 Gemini API 拒绝：${shortDetail || 'Invalid argument'}`,
      { status: 400, code: 'bad_request', retryable: false, fatal: true }
    );
  }

  if (httpStatus === 404 || /NOT_FOUND/i.test(combined)) {
    return new GeminiApiError(
      `[404] 模型 ${modelName || ''} 不存在或不可用，请在 API 设置中检查模型名称。`,
      { status: 404, code: 'bad_request', retryable: false, fatal: true }
    );
  }

  if (httpStatus >= 500 || httpStatus === 408 || /UNAVAILABLE|DEADLINE_EXCEEDED|OVERLOADED/i.test(combined)) {
    return new GeminiApiError(
      `[${httpStatus}] Google Gemini 服务暂时波动或过载，可稍后自动重试。${shortDetail ? ` (${shortDetail})` : ''}`,
      { status: httpStatus >= 500 ? httpStatus : 503, code: 'upstream_transient', retryable: true, fatal: false }
    );
  }

  return new GeminiApiError(
    `[${httpStatus}] ${shortDetail || 'Gemini API 请求失败，请稍后重试'}`,
    { status: httpStatus || 500, code: 'unknown', retryable: false, fatal: false }
  );
}

export function getGeminiErrorMeta(err: unknown, fallback = 'Gemini API 请求失败，请稍后重试'): GeminiErrorMeta {
  if (err instanceof GeminiApiError) {
    return {
      error: err.message,
      status: err.status,
      code: err.code,
      retryable: err.retryable,
      fatal: err.fatal,
    };
  }
  if (isAbortErr(err)) {
    return {
      error: '任务已中止',
      status: 499,
      code: 'aborted',
      retryable: false,
      fatal: true,
    };
  }
  const msg = formatGeminiError(err, fallback);
  const isTransient = /429|503|504|DEADLINE|UNAVAILABLE|OVERLOADED|fetch failed|timeout/i.test(msg);
  return {
    error: msg,
    status: isTransient ? 503 : 500,
    code: isTransient ? 'upstream_transient' : 'unknown',
    retryable: isTransient,
    fatal: !isTransient,
  };
}

/**
 * Lightweight direct REST client for Google Gemini v1beta Interactions API.
 * Avoids bundling heavy SDK validators on Cloudflare Workers (saving CPU/RAM)
 * and disables hidden 4x SDK retries on permanent 429 Free-Tier rejections.
 */
async function createInteractionRest(
  cfg: GeminiConfig,
  payload: Record<string, unknown>,
  opts?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<any> {
  if (opts?.signal?.aborted) {
    throw createAbortError();
  }

  const timeoutMs = opts?.timeoutMs ?? 300_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Gemini API 请求超时')), timeoutMs);

  const onParentAbort = () => controller.abort(opts?.signal?.reason || createAbortError());
  opts?.signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(GEMINI_INTERACTIONS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-goog-api-key': cfg.apiKey,
      },
      body: JSON.stringify({ store: false, ...payload }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw classifyHttpError(res.status, errText, String(payload.model || ''));
    }

    return await res.json();
  } catch (err) {
    if (err instanceof GeminiApiError) throw err;
    if (opts?.signal?.aborted || isAbortErr(err)) throw createAbortError();
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (/abort|timeout/i.test(rawMsg)) {
      throw new GeminiApiError('Gemini 上游请求超时，请重试', {
        status: 504,
        code: 'timeout',
        retryable: true,
        fatal: false,
      });
    }
    throw new GeminiApiError(`上游网络异常：${formatGeminiError(err)}`, {
      status: 503,
      code: 'upstream_transient',
      retryable: true,
      fatal: false,
    });
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener('abort', onParentAbort);
  }
}

function extractFromInteraction(interaction: any): { images: ExtractedImage[]; text: string } {
  const images: ExtractedImage[] = [];
  const textChunks: string[] = [];

  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  for (const step of steps) {
    if (step?.type !== 'model_output') continue;
    const content = Array.isArray(step?.content) ? step.content : [];
    for (const block of content) {
      if (block?.type === 'image' && block?.data) {
        images.push({
          data: block.data,
          mimeType: block.mime_type || 'image/png',
        });
      } else if (block?.type === 'text' && typeof block?.text === 'string') {
        textChunks.push(block.text);
      }
    }
  }

  // Fallback for legacy outputs array shape if returned by any custom proxy/model
  if (images.length === 0 && Array.isArray(interaction?.outputs)) {
    for (const block of interaction.outputs) {
      if (block?.type === 'image' && block?.data) {
        images.push({ data: block.data, mimeType: block.mime_type || 'image/png' });
      } else if (block?.type === 'text' && typeof block?.text === 'string') {
        textChunks.push(block.text);
      }
    }
  }

  if (images.length === 0 && interaction?.output_image?.data) {
    images.push({
      data: interaction.output_image.data,
      mimeType: interaction.output_image.mime_type || 'image/png',
    });
  }
  if (textChunks.length === 0 && typeof interaction?.output_text === 'string') {
    textChunks.push(interaction.output_text);
  }

  return { images, text: textChunks.join('\n').trim() };
}

export function formatGeminiError(err: unknown, fallback = 'Gemini API 请求失败，请稍后重试'): string {
  if (err instanceof GeminiApiError) return err.message;
  let msg = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  msg = msg.trim();

  if (msg.startsWith('{') || msg.includes('{"error":')) {
    try {
      const start = msg.indexOf('{');
      const parsed = JSON.parse(msg.slice(start));
      const inner = parsed?.error?.message || parsed?.message || parsed?.error?.status;
      const code = parsed?.error?.code || parsed?.code;
      if (typeof inner === 'string' && inner.trim()) {
        msg = code ? `[${code}] ${inner.trim()}` : inner.trim();
      }
    } catch {
      // keep raw message
    }
  }
  if (msg.length > 340) msg = `${msg.slice(0, 330)}...`;
  return msg || fallback;
}

async function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await new Promise((r) => setTimeout(r, ms));
    return;
  }
  if (signal.aborted) throw createAbortError();
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function invokeNanoBanana3(
  cfg: GeminiConfig,
  args: {
    prompt: string;
    inputImages?: string[];
    aspectRatio?: string;
    imageSize?: '1K' | '2K';
    transparent?: boolean;
    thinkingLevel?: 'minimal' | 'medium' | 'high';
    signal?: AbortSignal;
    /** Number of transient retries inside this call (default 0 for single-step stateless endpoints so browser handles backoff). */
    transientRetries?: number;
  }
): Promise<{ images: ExtractedImage[]; text: string; model: string }> {
  const { imageModel } = resolveModels(cfg);

  const inputBlocks: any[] = [];
  if (args.inputImages && args.inputImages.length > 0) {
    for (const img of args.inputImages) {
      const { data, mimeType } = stripDataUrl(img);
      inputBlocks.push({ type: 'image', mime_type: mimeType, data });
    }
  }
  inputBlocks.push({ type: 'text', text: args.prompt });

  const responseFormat: Record<string, any> = {
    type: 'image',
    mime_type: 'image/png',
    image_size: args.imageSize || '1K',
  };
  if (args.aspectRatio) {
    responseFormat.aspect_ratio = args.aspectRatio;
  }
  if (args.transparent) {
    responseFormat.background = 'transparent';
  }

  const req: Record<string, any> = {
    model: imageModel,
    input: inputBlocks.length === 1 ? args.prompt : inputBlocks,
    response_format: responseFormat,
  };
  if (args.thinkingLevel) {
    req.generation_config = { thinking_level: args.thinkingLevel };
  }

  const maxTransientRetries = args.transientRetries ?? 0;
  let thinkingStripped = false;
  let transientAttempt = 0;

  while (true) {
    try {
      const interaction = await createInteractionRest(cfg, req, { signal: args.signal });
      const parsed = extractFromInteraction(interaction);
      if (parsed.images.length > 0) {
        return { images: parsed.images, text: parsed.text, model: imageModel };
      }
      throw new GeminiApiError(parsed.text || 'Nano Banana 3 未返回图像数据', {
        status: 502,
        code: 'upstream_transient',
        retryable: true,
        fatal: false,
      });
    } catch (err) {
      if (isAbortErr(err)) throw err;
      const apiErr = err instanceof GeminiApiError ? err : null;
      const errStr = String((err as any)?.message || err);

      // Compatibility fallback if a user configures a custom older model that rejects thinking_level
      if (!thinkingStripped && /thinking_level|Unknown name/i.test(errStr) && req.generation_config) {
        thinkingStripped = true;
        delete req.generation_config;
        continue;
      }

      // Never retry permanent auth/billing/free-tier/400 errors!
      if (apiErr && (apiErr.fatal || !apiErr.retryable)) {
        throw apiErr;
      }

      if (apiErr?.retryable && transientAttempt < maxTransientRetries) {
        const delayMs = 2500 * Math.pow(2, transientAttempt);
        transientAttempt++;
        await sleepWithSignal(delayMs, args.signal);
        continue;
      }

      throw err;
    }
  }
}

async function invokeVisionJson(
  cfg: GeminiConfig,
  prompt: string,
  inputImage?: string,
  signal?: AbortSignal
): Promise<string> {
  const { visionModel } = resolveModels(cfg);

  const input: any = inputImage
    ? [
        {
          type: 'image',
          mime_type: stripDataUrl(inputImage).mimeType,
          data: stripDataUrl(inputImage).data,
        },
        { type: 'text', text: prompt },
      ]
    : prompt;

  const interaction = await createInteractionRest(
    cfg,
    {
      model: visionModel,
      input,
    },
    { signal, timeoutMs: 60_000 }
  );
  const parsed = extractFromInteraction(interaction);
  return parsed.text;
}

export async function testGeminiConnection(
  cfg: GeminiConfig,
  signal?: AbortSignal
): Promise<{
  ok: boolean;
  imageModel: string;
  visionModel: string;
  latencyMs: number;
  message: string;
}> {
  const start = Date.now();
  const { imageModel, visionModel } = resolveModels(cfg);
  await invokeVisionJson(cfg, 'Return ONLY valid JSON: {"status":"ok"}', undefined, signal);
  const latencyMs = Date.now() - start;
  return {
    ok: true,
    imageModel,
    visionModel,
    latencyMs,
    message: `API Key 连通正常 (${latencyMs}ms · 文本模型 ${visionModel} 可用；注意：图像生成/拆件模型 ${imageModel} 需已开通计费的 Paid Tier Key)`,
  };
}

export async function generateCharacterWithNB3(
  cfg: GeminiConfig,
  req: GenerateCharacterRequest,
  signal?: AbortSignal
): Promise<{ imageUrl: string; text?: string; model: string }> {
  const aspectRatio = req.aspectRatio || '3:4';
  const imageSize = req.imageSize || '2K';

  const engineeredPrompt = [
    'Create a commercial Live2D VTuber character bust-up illustration in ultra-refined Japanese anime art style (crisp delicate lineart, luminous painterly cel-shading, glossy volumetric hair strands, detailed gem-like irises with specular highlights, soft rosy cheek shading).',
    `Character design brief: ${req.prompt}`,
    'Strict Live2D rigging composition rules:',
    '- Strictly symmetrical front-facing bust-up / upper-body pose centered in frame.',
    '- Head centered horizontally in upper half; shoulders, neck, collar, and upper torso clearly visible below.',
    '- Eyes wide open, symmetric, crisp white sclera + detailed colored iris looking directly forward.',
    '- Relaxed small closed smiling mouth; clean nose dot.',
    '- Arms hanging naturally to the sides (never crossing in front of chest or face).',
    '- Isolated cleanly on a transparent background with crisp anti-aliased silhouette edges, zero drop shadow, zero outer glow, zero halo.',
  ].join('\n');

  const result = await invokeNanoBanana3(cfg, {
    prompt: engineeredPrompt,
    inputImages: req.referenceImage ? [req.referenceImage] : undefined,
    aspectRatio,
    imageSize,
    transparent: true,
    thinkingLevel: 'medium',
    signal,
    transientRetries: 1,
  });

  if (result.images.length === 0) {
    throw new Error('Nano Banana 3 未返回立绘图像，请检查提示词与 API 配额。');
  }

  return {
    imageUrl: toDataUrl(result.images[0].data, result.images[0].mimeType),
    text: result.text,
    model: result.model,
  };
}

export async function isolateCharacterBackground(
  cfg: GeminiConfig,
  imageInput: string,
  aspectRatio = '3:4',
  imageSize: '1K' | '2K' = '1K',
  signal?: AbortSignal
): Promise<string> {
  const result = await invokeNanoBanana3(cfg, {
    inputImages: [imageInput],
    aspectRatio,
    imageSize,
    transparent: true,
    thinkingLevel: 'medium',
    signal,
    transientRetries: 0,
    prompt:
      'Segment and isolate ONLY the anime character onto a transparent background. ' +
      'Preserve every pixel of the character at the EXACT original canvas coordinates, scale, framing, colors, and fine hair edges. ' +
      'Do not crop, zoom, shift, or modify facial details. Remove the entire background cleanly with zero fringe.',
  });
  return toDataUrl(result.images[0].data, result.images[0].mimeType);
}

export function inferAspectRatio(width?: number, height?: number): '3:4' | '1:1' | '2:3' | '4:5' {
  if (!width || !height) return '3:4';
  const r = width / height;
  if (Math.abs(r - 1) < 0.12) return '1:1';
  if (r < 0.7) return '2:3';
  if (r > 0.77) return '4:5';
  return '3:4';
}

export interface LandmarkDetectionResult {
  landmarks: AvatarLandmarks;
  hasTwinTails: boolean;
  hasLongBackHair: boolean;
  hasAhoge: boolean;
}

export function getDefaultLandmarks(): AvatarLandmarks {
  return {
    headPivot: { x: 0.5, y: 0.48 },
    neckPivot: { x: 0.5, y: 0.55 },
    headCenter: { x: 0.5, y: 0.34 },
    faceRadius: { rx: 0.16, ry: 0.18 },
    eyeR: { x: 0.42, y: 0.345, w: 0.085, h: 0.055 },
    eyeL: { x: 0.58, y: 0.345, w: 0.085, h: 0.055 },
    nose: { x: 0.5, y: 0.388 },
    mouth: { x: 0.5, y: 0.435, w: 0.06, h: 0.03 },
    browR: { x: 0.42, y: 0.295, w: 0.08 },
    browL: { x: 0.58, y: 0.295, w: 0.08 },
    earR: { x: 0.345, y: 0.365 },
    earL: { x: 0.655, y: 0.365 },
    cheekR: { x: 0.39, y: 0.395 },
    cheekL: { x: 0.61, y: 0.395 },
    bustCenter: { x: 0.5, y: 0.72, w: 0.32, h: 0.22 },
    hairRootR: { x: 0.28, y: 0.18 },
    hairRootL: { x: 0.72, y: 0.18 },
    bangsRoot: { x: 0.5, y: 0.14 },
  };
}

function clamp01(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(0.98, Math.max(0.02, n)) : fallback;
}

function clampLandmarks(l: any): AvatarLandmarks {
  const d = getDefaultLandmarks();
  return {
    headPivot: { x: clamp01(l?.headPivot?.x, d.headPivot.x), y: clamp01(l?.headPivot?.y, d.headPivot.y) },
    neckPivot: { x: clamp01(l?.neckPivot?.x, d.neckPivot.x), y: clamp01(l?.neckPivot?.y, d.neckPivot.y) },
    headCenter: { x: clamp01(l?.headCenter?.x, d.headCenter.x), y: clamp01(l?.headCenter?.y, d.headCenter.y) },
    faceRadius: {
      rx: Math.min(0.35, Math.max(0.05, Number(l?.faceRadius?.rx) || d.faceRadius.rx)),
      ry: Math.min(0.35, Math.max(0.05, Number(l?.faceRadius?.ry) || d.faceRadius.ry)),
    },
    eyeR: {
      x: clamp01(l?.eyeR?.x, d.eyeR.x),
      y: clamp01(l?.eyeR?.y, d.eyeR.y),
      w: Math.min(0.22, Math.max(0.02, Number(l?.eyeR?.w) || d.eyeR.w)),
      h: Math.min(0.16, Math.max(0.015, Number(l?.eyeR?.h) || d.eyeR.h)),
    },
    eyeL: {
      x: clamp01(l?.eyeL?.x, d.eyeL.x),
      y: clamp01(l?.eyeL?.y, d.eyeL.y),
      w: Math.min(0.22, Math.max(0.02, Number(l?.eyeL?.w) || d.eyeL.w)),
      h: Math.min(0.16, Math.max(0.015, Number(l?.eyeL?.h) || d.eyeL.h)),
    },
    nose: { x: clamp01(l?.nose?.x, d.nose.x), y: clamp01(l?.nose?.y, d.nose.y) },
    mouth: {
      x: clamp01(l?.mouth?.x, d.mouth.x),
      y: clamp01(l?.mouth?.y, d.mouth.y),
      w: Math.min(0.18, Math.max(0.018, Number(l?.mouth?.w) || d.mouth.w)),
      h: Math.min(0.12, Math.max(0.012, Number(l?.mouth?.h) || d.mouth.h)),
    },
    browR: {
      x: clamp01(l?.browR?.x, d.browR.x),
      y: clamp01(l?.browR?.y, d.browR.y),
      w: Math.min(0.2, Math.max(0.02, Number(l?.browR?.w) || d.browR.w)),
    },
    browL: {
      x: clamp01(l?.browL?.x, d.browL.x),
      y: clamp01(l?.browL?.y, d.browL.y),
      w: Math.min(0.2, Math.max(0.02, Number(l?.browL?.w) || d.browL.w)),
    },
    earR: { x: clamp01(l?.earR?.x, d.earR.x), y: clamp01(l?.earR?.y, d.earR.y) },
    earL: { x: clamp01(l?.earL?.x, d.earL.x), y: clamp01(l?.earL?.y, d.earL.y) },
    cheekR: { x: clamp01(l?.cheekR?.x, d.cheekR.x), y: clamp01(l?.cheekR?.y, d.cheekR.y) },
    cheekL: { x: clamp01(l?.cheekL?.x, d.cheekL.x), y: clamp01(l?.cheekL?.y, d.cheekL.y) },
    bustCenter: {
      x: clamp01(l?.bustCenter?.x, d.bustCenter.x),
      y: clamp01(l?.bustCenter?.y, d.bustCenter.y),
      w: Math.min(0.55, Math.max(0.1, Number(l?.bustCenter?.w) || d.bustCenter.w)),
      h: Math.min(0.4, Math.max(0.08, Number(l?.bustCenter?.h) || d.bustCenter.h)),
    },
    hairRootR: { x: clamp01(l?.hairRootR?.x, d.hairRootR.x), y: clamp01(l?.hairRootR?.y, d.hairRootR.y) },
    hairRootL: { x: clamp01(l?.hairRootL?.x, d.hairRootL.x), y: clamp01(l?.hairRootL?.y, d.hairRootL.y) },
    bangsRoot: { x: clamp01(l?.bangsRoot?.x, d.bangsRoot.x), y: clamp01(l?.bangsRoot?.y, d.bangsRoot.y) },
  };
}

export async function detectCharacterLandmarks(
  cfg: GeminiConfig,
  imageInput: string,
  signal?: AbortSignal
): Promise<LandmarkDetectionResult> {
  try {
    const raw = await invokeVisionJson(
      cfg,
      `Analyze this anime character illustration and detect precise normalized coordinates in [0.0, 1.0] (x=0 left edge, x=1 right edge, y=0 top edge, y=1 bottom edge) for commercial Live2D rigging.
IMPORTANT LIVE2D L/R CONVENTION:
- eyeR / browR / earR / cheekR / hairRootR = character's RIGHT side (VIEWER'S LEFT half of image, x < 0.5)
- eyeL / browL / earL / cheekL / hairRootL = character's LEFT side (VIEWER'S RIGHT half of image, x > 0.5)
- hasLongBackHair: TRUE only if there is an actual curtain of long loose back hair hanging behind the torso/shoulders (FALSE if the character only has twin-tails tied up on the sides and short back hair ending near the nape/neck!).
Return ONLY raw valid JSON matching this schema (no markdown fences):
{
  "hasTwinTails": boolean,
  "hasLongBackHair": boolean,
  "hasAhoge": boolean,
  "landmarks": {
    "headPivot": { "x": number, "y": number },
    "neckPivot": { "x": number, "y": number },
    "headCenter": { "x": number, "y": number },
    "faceRadius": { "rx": number, "ry": number },
    "eyeR": { "x": number, "y": number, "w": number, "h": number },
    "eyeL": { "x": number, "y": number, "w": number, "h": number },
    "nose": { "x": number, "y": number },
    "mouth": { "x": number, "y": number, "w": number, "h": number },
    "browR": { "x": number, "y": number, "w": number },
    "browL": { "x": number, "y": number, "w": number },
    "earR": { "x": number, "y": number },
    "earL": { "x": number, "y": number },
    "cheekR": { "x": number, "y": number },
    "cheekL": { "x": number, "y": number },
    "bustCenter": { "x": number, "y": number, "w": number, "h": number },
    "hairRootR": { "x": number, "y": number },
    "hairRootL": { "x": number, "y": number },
    "bangsRoot": { "x": number, "y": number }
  }
}`,
      imageInput,
      signal
    );
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : raw);
    if (parsed?.landmarks?.eyeL && parsed?.landmarks?.eyeR) {
      const hasLongBackHair = Boolean(parsed.hasLongBackHair);
      const landmarks = clampLandmarks(parsed.landmarks);
      landmarks.hasLongBackHair = hasLongBackHair;
      return {
        landmarks,
        hasTwinTails: Boolean(parsed.hasTwinTails),
        hasLongBackHair,
        hasAhoge: Boolean(parsed.hasAhoge),
      };
    }
  } catch (err) {
    // Propagate abort & fatal key/auth/billing/bad-request errors immediately so we never launch 30 doomed image calls!
    if (isAbortErr(err)) throw err;
    if (err instanceof GeminiApiError && err.fatal) throw err;
    console.warn('[Landmarks] Fallback to default proportions:', err instanceof Error ? err.message : err);
  }
  const fallback = getDefaultLandmarks();
  fallback.hasLongBackHair = false;
  return { landmarks: fallback, hasTwinTails: true, hasLongBackHair: false, hasAhoge: true };
}

interface PartSpec {
  role: PartRole;
  id: string;
  name: string;
  group: PartGroup;
  zIndex: number;
  depth: number;
  followHead: number;
  physicsWeight: number;
  meshCols: number;
  meshRows: number;
  clipBy?: string;
  getPivot: (l: AvatarLandmarks) => { x: number; y: number };
  prompt: string;
}

const STYLE_LOCK =
  'EXACT ART-STYLE & RENDERING LOCK: Strictly preserve the EXACT painterly brushwork, shading softness, color saturation, warm/cool lighting, line weight, and illustration texture of the input artwork — NEVER downgrade painterly/semi-realistic artwork into flat cel-shaded anime.';

const REGISTRATION_GUARD =
  'STRICT PIXEL REGISTRATION: Keep every pixel of this part at its EXACT original full-canvas coordinates, scale, and framing. Never crop, never recenter, never zoom, never shift. Output on a transparent background with crisp anti-aliased edges and zero halo.';

const AMODAL_GUARD =
  'AMODAL SOLID COMPLETION: Reconstruct occluded interior areas hidden behind overlapping layers so there are ZERO hollow cutouts or gaps during Live2D motion.';

export function getPrecisionPartSpecs(
  hasTwinTails: boolean,
  hasAhoge: boolean,
  hasLongBackHair = false
): PartSpec[] {
  const backHairPrompt = hasLongBackHair
    ? `Extract ONLY the COMPLETE, 100% SOLID back hair hanging behind the head, neck, and shoulders, strictly matching the EXACT outer silhouette of the original back hair. Remove face, body, outfit, bangs, side locks, and twin-tails. Solidly fill the hidden interior behind head and neck. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`
    : `Extract ONLY the short rear scalp/nape back-hair cap directly behind the head and upper neck (ending strictly AT OR ABOVE the collar/neck line — DO NOT invent or paint any long back hair hanging down behind the shoulders, jacket, or torso because this character's long hair is ONLY in her separate twin-tails!). Solidly fill behind the head oval so head turns never leave a gap behind the ears/jaw, while keeping everything below the neck completely transparent. ${STYLE_LOCK} ${REGISTRATION_GUARD}`;

  const specs: PartSpec[] = [];

  // Only include a separate `back_hair` layer when the character truly has unified long flowing back hair.
  // Short-hair / twin-tail characters omit `back_hair` completely so turning the head never leaks behind shoulders.
  if (hasLongBackHair) {
    specs.push({
      role: 'back_hair',
      id: 'back_hair',
      name: '整体后发（三段摆锤）',
      group: 'hair',
      zIndex: 10,
      depth: -0.45,
      followHead: 0.9,
      physicsWeight: 0.85,
      meshCols: 14,
      meshRows: 14,
      getPivot: (l) => ({ x: l.headCenter.x, y: l.bangsRoot.y }),
      prompt: backHairPrompt,
    });
  }

  if (hasTwinTails) {
    specs.push(
      {
        role: 'twin_tail_r',
        id: 'twin_tail_r',
        name: '右双马尾（画左）',
        group: 'hair',
        zIndex: 14,
        depth: -0.42,
        followHead: 0.92,
        physicsWeight: 1.0,
        meshCols: 12,
        meshRows: 20,
        getPivot: (l) => l.hairRootR,
        prompt: `Extract ONLY the COMPLETE, SOLID twin-tail hair bundle and ribbon on the VIEWER'S LEFT half of the image. Reconstruct any strands hidden behind the shoulder or arm cleanly. Remove head, face, body, bangs, back hair, and right-side twin-tail completely. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
      },
      {
        role: 'twin_tail_l',
        id: 'twin_tail_l',
        name: '左双马尾（画右）',
        group: 'hair',
        zIndex: 15,
        depth: -0.42,
        followHead: 0.92,
        physicsWeight: 1.0,
        meshCols: 12,
        meshRows: 20,
        getPivot: (l) => l.hairRootL,
        prompt: `Extract ONLY the COMPLETE, SOLID twin-tail hair bundle and ribbon on the VIEWER'S RIGHT half of the image. Reconstruct any strands hidden behind the shoulder or arm cleanly. Remove head, face, body, bangs, back hair, and left-side twin-tail completely. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
      }
    );
  }

  specs.push(
    {
      role: 'arm_r',
      id: 'arm_r',
      name: '右臂与衣袖（画左·肩关节）',
      group: 'body',
      zIndex: 18,
      depth: -0.16,
      followHead: 0.04,
      physicsWeight: 0.45,
      meshCols: 10,
      meshRows: 16,
      getPivot: (l) => ({
        x: Math.max(0.08, l.bustCenter.x - l.bustCenter.w * 0.56),
        y: Math.max(0.18, l.neckPivot.y + 0.06),
      }),
      prompt: `Extract ONLY the COMPLETE, 100% SOLID arm, sleeve, cuff, and hand on the VIEWER'S LEFT side of the character. Extend the upper shoulder cap smoothly inward by ~18 pixels behind the torso raglan seam (LIVE2D SHOULDER-TUCK) so shoulder-pivoted breathing swing NEVER opens a gap! Remove torso chest, neck, head, hair, and the opposite right-side arm completely. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'arm_l',
      id: 'arm_l',
      name: '左臂与衣袖（画右·肩关节）',
      group: 'body',
      zIndex: 18,
      depth: -0.16,
      followHead: 0.04,
      physicsWeight: 0.45,
      meshCols: 10,
      meshRows: 16,
      getPivot: (l) => ({
        x: Math.min(0.92, l.bustCenter.x + l.bustCenter.w * 0.56),
        y: Math.max(0.18, l.neckPivot.y + 0.06),
      }),
      prompt: `Extract ONLY the COMPLETE, 100% SOLID arm, sleeve, cuff, and hand on the VIEWER'S RIGHT side of the character. Extend the upper shoulder cap smoothly inward by ~18 pixels behind the torso raglan seam (LIVE2D SHOULDER-TUCK) so shoulder-pivoted breathing swing NEVER opens a gap! Remove torso chest, neck, head, hair, and the opposite left-side arm completely. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'body',
      id: 'body',
      name: '躯干与衣领（含颈塞）',
      group: 'body',
      zIndex: 20,
      depth: -0.1,
      followHead: 0.08,
      physicsWeight: 0.35,
      meshCols: 16,
      meshRows: 24,
      getPivot: (l) => l.neckPivot,
      prompt: `Extract ONLY the COMPLETE, 100% SOLID neck, collar, chest torso, jacket/top, skirt/waist, and upper legs — cleanly removing both hanging outer arms/sleeves along the natural shoulder/raglan seam (the arms are separate layers tucked behind zIndex 18). Remove head, face, ears, and ALL hair strands. Reconstruct fabric/skin cleanly behind removed hair. LIVE2D NECK-PLUG & GLUE SEAM: Extend the neck cylinder cleanly upward by 28% into the hidden jaw area with a smooth rounded skin top so head tilt/turn never cracks at the chin. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'ear_r',
      id: 'ear_r',
      name: '右耳（画左·反视差）',
      group: 'head',
      zIndex: 28,
      depth: -0.32,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 4,
      meshRows: 4,
      getPivot: (l) => l.earR,
      prompt: `Extract ONLY the single complete ear on the VIEWER'S LEFT side of the head, matching the exact painterly skin tone and shading of the input image. Remove face, hair, body, and opposite ear completely. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'ear_l',
      id: 'ear_l',
      name: '左耳（画右·反视差）',
      group: 'head',
      zIndex: 29,
      depth: -0.32,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 4,
      meshRows: 4,
      getPivot: (l) => l.earL,
      prompt: `Extract ONLY the single complete ear on the VIEWER'S RIGHT side of the head, matching the exact painterly skin tone and shading of the input image. Remove face, hair, body, and opposite ear completely. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'head_base',
      id: 'head_base',
      name: '无耳脸部底模（含补全额头）',
      group: 'head',
      zIndex: 35,
      depth: 0.05,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 16,
      meshRows: 16,
      getPivot: (l) => l.headPivot,
      prompt: `Extract the EARLESS, FEATURELESS oval head and face skin base from the input illustration while STRICTLY PRESERVING the exact original painterly skin complexion, warm rosy peach cheek blush, soft jaw/cheek shading, and delicate painterly jawline contour! Do NOT whiten, flatten, or cel-shade the face! LIVE2D FOREHEAD OVERPAINT (描き足し): Completely remove ALL front bangs and hair strands covering the forehead/temples, and solidly inpaint the entire hidden forehead oval with matching clean painterly skin so lifting or swaying bangs NEVER reveals dark hair residue or blank cutouts. Erase eyes, eyelashes, eyebrows, nose, mouth, ears, and neck below the chin cleanly. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'nose',
      id: 'nose',
      name: '鼻尖（高景深视差）',
      group: 'face',
      zIndex: 38,
      depth: 0.88,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 2,
      meshRows: 2,
      getPivot: (l) => l.nose,
      prompt: `Extract ONLY the tiny delicate nose dot/line and micro shadow stroke itself (strictly 10-20 pixels wide, ZERO surrounding opaque cheek/skin patch!). Everything outside the tiny nose mark must be 100% transparent. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_r_sclera',
      id: 'eye_r_sclera',
      name: '右眼眼白（饱满蒙版基体）',
      group: 'face',
      zIndex: 42,
      depth: 0.72,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 8,
      meshRows: 6,
      getPivot: (l) => ({ x: l.eyeR.x, y: l.eyeR.y }),
      prompt: `Paint ONLY the COMPLETE, FULL-HEIGHT, PLUMP eye-white sclera fill shape for the single eye on the VIEWER'S LEFT half of the image. CRITICAL FULL-HEIGHT MASK RULE: The sclera must cover the ENTIRE vertical opening from the underside of the upper eyelash all the way down to the lower eyelid line (never a thin flat strip!), filled with luminous soft white + subtle cool-blue upper-lid cast shadow, with NO iris, NO pupil, NO eyelashes, NO skin, NO hair. This full eye opening acts as the Live2D stencil mask for the entire iris! ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_l_sclera',
      id: 'eye_l_sclera',
      name: '左眼眼白（饱满蒙版基体）',
      group: 'face',
      zIndex: 43,
      depth: 0.72,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 8,
      meshRows: 6,
      getPivot: (l) => ({ x: l.eyeL.x, y: l.eyeL.y }),
      prompt: `Paint ONLY the COMPLETE, FULL-HEIGHT, PLUMP eye-white sclera fill shape for the single eye on the VIEWER'S RIGHT half of the image. CRITICAL FULL-HEIGHT MASK RULE: The sclera must cover the ENTIRE vertical opening from the underside of the upper eyelash all the way down to the lower eyelid line (never a thin flat strip!), filled with luminous soft white + subtle cool-blue upper-lid cast shadow, with NO iris, NO pupil, NO eyelashes, NO skin, NO hair. This full eye opening acts as the Live2D stencil mask for the entire iris! ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_r_iris',
      id: 'eye_r_iris',
      name: '右眼虹膜与高光（裁剪）',
      group: 'face',
      zIndex: 44,
      depth: 0.74,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 6,
      meshRows: 6,
      clipBy: 'eye_r_sclera',
      getPivot: (l) => ({ x: l.eyeR.x, y: l.eyeR.y }),
      prompt: `Extract ONLY the COMPLETE luminous jewel-like colored iris, pupil, and specular highlights of the single eye on the VIEWER'S LEFT half of the image (gently rounding out the hidden top rim of the iris behind the upper lash so downward gaze never clips flat). Remove white sclera, eyelashes, eyelid, skin, hair, and the other eye completely. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_l_iris',
      id: 'eye_l_iris',
      name: '左眼虹膜与高光（裁剪）',
      group: 'face',
      zIndex: 45,
      depth: 0.74,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 6,
      meshRows: 6,
      clipBy: 'eye_l_sclera',
      getPivot: (l) => ({ x: l.eyeL.x, y: l.eyeL.y }),
      prompt: `Extract ONLY the COMPLETE luminous jewel-like colored iris, pupil, and specular highlights of the single eye on the VIEWER'S RIGHT half of the image (gently rounding out the hidden top rim of the iris behind the upper lash so downward gaze never clips flat). Remove white sclera, eyelashes, eyelid, skin, hair, and the other eye completely. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_r_lashes_lower',
      id: 'eye_r_lashes_lower',
      name: '右眼下睫毛（独立静止基线）',
      group: 'face',
      zIndex: 50,
      depth: 0.73,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 6,
      meshRows: 2,
      getPivot: (l) => ({ x: l.eyeR.x, y: l.eyeR.y + l.eyeR.h * 0.45 }),
      prompt: `Extract ONLY the delicate lower eyelash line and tiny lower lash hairs underneath the single eye on the VIEWER'S LEFT half of the image. STRICT EXCLUSION: Do NOT include the upper eyelash, do NOT include the double-eyelid crease, do NOT include the eyebrow, sclera, iris, or skin. ONLY the thin lower eyelid line! ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_l_lashes_lower',
      id: 'eye_l_lashes_lower',
      name: '左眼下睫毛（独立静止基线）',
      group: 'face',
      zIndex: 51,
      depth: 0.73,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 6,
      meshRows: 2,
      getPivot: (l) => ({ x: l.eyeL.x, y: l.eyeL.y + l.eyeL.h * 0.45 }),
      prompt: `Extract ONLY the delicate lower eyelash line and tiny lower lash hairs underneath the single eye on the VIEWER'S RIGHT half of the image. STRICT EXCLUSION: Do NOT include the upper eyelash, do NOT include the double-eyelid crease, do NOT include the eyebrow, sclera, iris, or skin. ONLY the thin lower eyelid line! ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_r_lashes_upper',
      id: 'eye_r_lashes_upper',
      name: '右眼上睫毛（纯上眼线弧变形）',
      group: 'face',
      zIndex: 52,
      depth: 0.75,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 8,
      meshRows: 4,
      getPivot: (l) => ({ x: l.eyeR.x, y: l.eyeR.y - l.eyeR.h * 0.25 }),
      prompt: `Extract ONLY the lush UPPER eyelash arch and outer wing lashes of the single eye on the VIEWER'S LEFT half of the image (preserving exact painterly lash feathering and warm-dark pigment). CRITICAL STRICT EXCLUSION: Do NOT include the lower eyelash line, do NOT include the eyebrow, do NOT include the sclera or iris, and do NOT include the detached upper eyelid crease line. Strictly ONLY the upper eyelash arch! ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_l_lashes_upper',
      id: 'eye_l_lashes_upper',
      name: '左眼上睫毛（纯上眼线弧变形）',
      group: 'face',
      zIndex: 53,
      depth: 0.75,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 8,
      meshRows: 4,
      getPivot: (l) => ({ x: l.eyeL.x, y: l.eyeL.y - l.eyeL.h * 0.25 }),
      prompt: `Extract ONLY the lush UPPER eyelash arch and outer wing lashes of the single eye on the VIEWER'S RIGHT half of the image (preserving exact painterly lash feathering and warm-dark pigment). CRITICAL STRICT EXCLUSION: Do NOT include the lower eyelash line, do NOT include the eyebrow, do NOT include the sclera or iris, and do NOT include the detached upper eyelid crease line. Strictly ONLY the upper eyelash arch! ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_r_crease',
      id: 'eye_r_crease',
      name: '右眼双眼皮褶皱',
      group: 'face',
      zIndex: 54,
      depth: 0.74,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 6,
      meshRows: 2,
      getPivot: (l) => ({ x: l.eyeR.x, y: l.eyeR.y - l.eyeR.h * 0.52 }),
      prompt: `Extract ONLY the thin delicate double-eyelid fold line directly above the upper eyelash of the single eye on the VIEWER'S LEFT half of the image. Remove eyebrow, upper lashes, lower lashes, sclera, iris, skin, and hair completely. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_l_crease',
      id: 'eye_l_crease',
      name: '左眼双眼皮褶皱',
      group: 'face',
      zIndex: 55,
      depth: 0.74,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 6,
      meshRows: 2,
      getPivot: (l) => ({ x: l.eyeL.x, y: l.eyeL.y - l.eyeL.h * 0.52 }),
      prompt: `Extract ONLY the thin delicate double-eyelid fold line directly above the upper eyelash of the single eye on the VIEWER'S RIGHT half of the image. Remove eyebrow, upper lashes, lower lashes, sclera, iris, skin, and hair completely. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_r_closed',
      id: 'eye_r_closed',
      name: '右眼闭眼弧线',
      group: 'face',
      zIndex: 56,
      depth: 0.74,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 8,
      meshRows: 4,
      getPivot: (l) => ({ x: l.eyeR.x, y: l.eyeR.y + l.eyeR.h * 0.25 }),
      prompt: `Generate ONLY a graceful, cleanly closed anime/painterly eyelash curve for the single eye on the VIEWER'S LEFT half of the image, positioned along the lower-mid eyelid line where upper and lower lashes meet, matching the EXACT lash color, thickness, feathery outer tips, and painterly brushwork of the character's open upper lashes. Remove everything else completely. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'eye_l_closed',
      id: 'eye_l_closed',
      name: '左眼闭眼弧线',
      group: 'face',
      zIndex: 57,
      depth: 0.74,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 8,
      meshRows: 4,
      getPivot: (l) => ({ x: l.eyeL.x, y: l.eyeL.y + l.eyeL.h * 0.25 }),
      prompt: `Generate ONLY a graceful, cleanly closed anime/painterly eyelash curve for the single eye on the VIEWER'S RIGHT half of the image (strictly symmetrical mirror match in color, thickness, and brushwork to the left-side eye's lashes), positioned along the lower-mid eyelid line where upper and lower lashes meet. Remove everything else completely. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'mouth_closed',
      id: 'mouth_closed',
      name: '闭口微笑唇线',
      group: 'face',
      zIndex: 65,
      depth: 0.76,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 8,
      meshRows: 4,
      getPivot: (l) => ({ x: l.mouth.x, y: l.mouth.y }),
      prompt: `Extract ONLY the character's exact closed smiling mouth line and delicate glossy coral-peach lip shading from the input illustration (with crisp transparent edges fading smoothly into transparency, ZERO opaque skin rectangle). Remove all surrounding face skin, nose, eyes, hair, and body completely. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'mouth_cavity',
      id: 'mouth_cavity',
      name: '张口口腔（平滑唇色+清晰牙舌）',
      group: 'face',
      zIndex: 60,
      depth: 0.76,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 8,
      meshRows: 6,
      getPivot: (l) => ({ x: l.mouth.x, y: l.mouth.y }),
      prompt: `Generate ONLY a natural, softly painted open speaking "A" vowel mouth matching the EXACT horizontal width, gentle smiling corner curve, and soft coral-peach painterly lip color of the character's original closed mouth: soft warm-coral lip border (NOT harsh thick black outlines), deep warm-rose inner mouth cavity, a clean crisp pearly-white upper teeth band along the top rim, and a soft warm-pink tongue below. Positioned at the EXACT mouth coordinates of the input illustration. Everything else must be completely transparent. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'mouth_pout',
      id: 'mouth_pout',
      name: '嘟嘴 / O·U 圆唇',
      group: 'face',
      zIndex: 64,
      depth: 0.77,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 6,
      meshRows: 6,
      getPivot: (l) => ({ x: l.mouth.x, y: l.mouth.y }),
      prompt: `Generate ONLY a delicate, small softly painted "O" / "U" rounded speaking mouth in the EXACT SAME warm coral-peach painterly lip shading and brushwork as the character's original mouth (soft glossy coral-pink rounded lips framing a small warm-rose oral opening — NOT a flat cartoon circle!). Positioned at the exact mouth coordinates of the input illustration. Remove everything else completely. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'brow_r',
      id: 'brow_r',
      name: '右眉毛（画左）',
      group: 'face',
      zIndex: 68,
      depth: 0.76,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 8,
      meshRows: 2,
      getPivot: (l) => ({ x: l.browR.x, y: l.browR.y }),
      prompt: `Extract ONLY the single complete unbroken eyebrow on the VIEWER'S LEFT half of the face (reconstructing any section behind bangs cleanly in the exact painterly stroke weight and color). Remove skin, eyes, eyelashes, hair, and opposite eyebrow completely. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'brow_l',
      id: 'brow_l',
      name: '左眉毛（画右）',
      group: 'face',
      zIndex: 69,
      depth: 0.76,
      followHead: 1.0,
      physicsWeight: 0,
      meshCols: 8,
      meshRows: 2,
      getPivot: (l) => ({ x: l.browL.x, y: l.browL.y }),
      prompt: `Extract ONLY the single complete unbroken eyebrow on the VIEWER'S RIGHT half of the face (reconstructing any section behind bangs cleanly in the exact painterly stroke weight and color). Remove skin, eyes, eyelashes, hair, and opposite eyebrow completely. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'hair_side_r',
      id: 'hair_side_r',
      name: '右侧发（画左·二段物理）',
      group: 'hair',
      zIndex: 72,
      depth: 0.8,
      followHead: 1.0,
      physicsWeight: 0.85,
      meshCols: 10,
      meshRows: 14,
      getPivot: (l) => ({ x: l.headCenter.x - l.faceRadius.rx * 0.95, y: l.bangsRoot.y + 0.04 }),
      prompt: `Extract ONLY the exact visible face-framing cheek side hair locks on the VIEWER'S LEFT side of the face (do NOT thicken or extend strands over the eye or cheek). Remove center bangs, back hair, twin-tails, face, body, and opposite right-side locks completely. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'hair_side_l',
      id: 'hair_side_l',
      name: '左侧发（画右·二段物理）',
      group: 'hair',
      zIndex: 73,
      depth: 0.8,
      followHead: 1.0,
      physicsWeight: 0.85,
      meshCols: 10,
      meshRows: 14,
      getPivot: (l) => ({ x: l.headCenter.x + l.faceRadius.rx * 0.95, y: l.bangsRoot.y + 0.04 }),
      prompt: `Extract ONLY the exact visible face-framing cheek side hair locks on the VIEWER'S RIGHT side of the face (do NOT thicken or extend strands over the eye or cheek). Remove center bangs, back hair, twin-tails, face, body, and opposite left-side locks completely. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    },
    {
      role: 'front_hair',
      id: 'front_hair',
      name: '中刘海与头顶发冠',
      group: 'hair',
      zIndex: 76,
      depth: 0.88,
      followHead: 1.0,
      physicsWeight: 0.55,
      meshCols: 14,
      meshRows: 12,
      getPivot: (l) => l.bangsRoot,
      prompt: `Extract ONLY the EXACT visible center front bangs and upper crown scalp hair from the input illustration (excluding long cheek side-locks, back hair, twin-tails, and top ahoge cowlick). CRITICAL OPEN-GAP RULE: Do NOT lengthen, thicken, widen, or invent any extra hair strands covering the eyes, eyebrows, nose, or cheeks — preserve every open gap between bangs strands EXACTLY as in the input image. Remove face, eyes, eyebrows, mouth, body, and back hair completely. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    }
  );

  if (hasAhoge) {
    specs.push({
      role: 'ahoge',
      id: 'ahoge',
      name: '独立呆毛（弹性物理）',
      group: 'hair',
      zIndex: 78,
      depth: 0.9,
      followHead: 1.0,
      physicsWeight: 1.0,
      meshCols: 6,
      meshRows: 6,
      getPivot: (l) => ({ x: l.headCenter.x, y: Math.max(0.03, l.bangsRoot.y - 0.03) }),
      prompt: `Extract ONLY the stray curved top cowlick / ahoge hair strand rising from the very top crown of the head. Remove all other hair, head, face, and body completely. ${STYLE_LOCK} ${REGISTRATION_GUARD}`,
    });
  }

  return specs;
}

function buildRigPart(
  spec: PartSpec,
  img: ExtractedImage,
  landmarks: AvatarLandmarks,
  width: number,
  height: number
): RigPart {
  return {
    id: spec.id,
    name: spec.name,
    role: spec.role,
    group: spec.group,
    imageUrl: toDataUrl(img.data, img.mimeType),
    zIndex: spec.zIndex,
    visible: true,
    opacity: 1,
    depth: spec.depth,
    pivot: spec.getPivot(landmarks),
    bounds: { x: 0, y: 0, w: width, h: height },
    meshCols: spec.meshCols,
    meshRows: spec.meshRows,
    physicsWeight: spec.physicsWeight,
    followHead: spec.followHead,
    clipBy: spec.clipBy,
    fullCanvas: true,
    source: 'nano-banana-3',
    promptHint: spec.prompt,
  };
}

const FAST_MACRO_ROLES: PartRole[] = ['back_hair', 'body', 'head_base', 'front_hair'];
const FAST_FACE_ROLES: PartRole[] = [
  'eye_r_sclera',
  'eye_l_sclera',
  'eye_r_iris',
  'eye_l_iris',
  'eye_r_lashes_upper',
  'eye_l_lashes_upper',
  'eye_r_closed',
  'eye_l_closed',
  'mouth_closed',
  'mouth_cavity',
  'brow_r',
  'brow_l',
];

export function planDecomposeSteps(
  mode: DecomposeMode,
  flags: { hasTwinTails: boolean; hasAhoge: boolean; hasLongBackHair: boolean }
): DecomposeStepPlan {
  const allSpecs = getPrecisionPartSpecs(flags.hasTwinTails, flags.hasAhoge, flags.hasLongBackHair);
  if (mode === 'fast-layered') {
    const macroRoles = FAST_MACRO_ROLES.filter((role) => allSpecs.some((s) => s.role === role));
    const faceSpecs = allSpecs.filter((s) => FAST_FACE_ROLES.includes(s.role));
    const orderedSpecs = [
      ...macroRoles
        .map((role) => allSpecs.find((s) => s.role === role)!)
        .filter(Boolean),
      ...faceSpecs,
    ];
    return {
      mode,
      tryNative4Layer: true,
      macroRoles,
      specs: orderedSpecs.map((s) => ({ id: s.id, role: s.role, name: s.name, zIndex: s.zIndex })),
    };
  }
  return {
    mode,
    tryNative4Layer: false,
    macroRoles: [],
    specs: allSpecs.map((s) => ({ id: s.id, role: s.role, name: s.name, zIndex: s.zIndex })),
  };
}

export async function extractSinglePartWithNB3(
  cfg: GeminiConfig,
  sourceImage: string,
  spec: PartSpec,
  landmarks: AvatarLandmarks,
  opts: {
    aspectRatio: string;
    imageSize: '1K' | '2K';
    width: number;
    height: number;
    customInstruction?: string;
    signal?: AbortSignal;
    transientRetries?: number;
  }
): Promise<RigPart> {
  const prompt = opts.customInstruction
    ? `${spec.prompt}\nAdditional artist refinement: ${opts.customInstruction}`
    : spec.prompt;

  const res = await invokeNanoBanana3(cfg, {
    inputImages: [sourceImage],
    prompt,
    aspectRatio: opts.aspectRatio,
    imageSize: opts.imageSize,
    transparent: true,
    thinkingLevel: 'high',
    signal: opts.signal,
    transientRetries: opts.transientRetries ?? 0,
  });

  if (res.images.length === 0) {
    throw new Error(`部件「${spec.name}」未返回有效图像`);
  }

  return buildRigPart(spec, res.images[0], landmarks, opts.width, opts.height);
}

export async function extractNative4LayersWithNB3(
  cfg: GeminiConfig,
  sourceImage: string,
  landmarks: AvatarLandmarks,
  opts: {
    aspectRatio?: string;
    imageSize?: '1K' | '2K';
    width?: number;
    height?: number;
    hasTwinTails?: boolean;
    hasAhoge?: boolean;
    hasLongBackHair?: boolean;
    signal?: AbortSignal;
  }
): Promise<RigPart[]> {
  const width = opts.width || 864;
  const height = opts.height || 1152;
  const aspectRatio = opts.aspectRatio || inferAspectRatio(width, height);
  const imageSize = opts.imageSize || '1K';
  const hasLongBackHair = opts.hasLongBackHair ?? Boolean(landmarks.hasLongBackHair);
  // Include back_hair spec even when hasLongBackHair is false so macro layer 0 always maps cleanly
  const allSpecs = getPrecisionPartSpecs(opts.hasTwinTails ?? true, opts.hasAhoge ?? true, true);

  const nativeRes = await invokeNanoBanana3(cfg, {
    inputImages: [sourceImage],
    aspectRatio,
    imageSize,
    transparent: false,
    thinkingLevel: 'high',
    signal: opts.signal,
    transientRetries: 0,
    prompt: [
      'Decompose this anime character illustration into 4 separate full-canvas registered transparent RGBA PNG layers, preserving the EXACT painterly art style and pixel coordinates:',
      hasLongBackHair
        ? '(1) Complete solid back hair & twin-tails behind the head and body on a transparent background;'
        : '(1) Short rear scalp/nape back hair behind the head ending at the neck line (plus twin-tails if any), with NO invented long hair behind the torso, on a transparent background;',
      '(2) Complete solid neck (with 25% rounded neck plug), collar, shoulders, outfit, and torso with head and hair removed on a transparent background;',
      '(3) Complete solid featureless oval face skin base preserving exact original cheek blush and painterly skin shading, with eyes, lashes, brows, mouth, bangs, and neck cleanly erased on a transparent background;',
      '(4) Exact visible front bangs and cheek side locks only (zero extra strands covering eyes) on a transparent background.',
    ].join(' '),
  });

  const parts: RigPart[] = [];
  if (nativeRes.images.length >= 4) {
    const slice = nativeRes.images.length > 4 ? nativeRes.images.slice(-4) : nativeRes.images.slice(0, 4);
    for (let i = 0; i < 4; i++) {
      const role = FAST_MACRO_ROLES[i];
      if (role === 'back_hair' && !hasLongBackHair) continue;
      const spec = allSpecs.find((s) => s.role === role);
      if (!spec) continue;
      parts.push(buildRigPart(spec, slice[i], landmarks, width, height));
    }
  }
  return parts;
}

export async function extractPartByRole(
  cfg: GeminiConfig,
  sourceImage: string,
  role: PartRole,
  landmarks: AvatarLandmarks,
  opts: {
    width?: number;
    height?: number;
    imageSize?: '1K' | '2K';
    aspectRatio?: string;
    customInstruction?: string;
    hasLongBackHair?: boolean;
    signal?: AbortSignal;
    transientRetries?: number;
  }
): Promise<RigPart> {
  const width = opts.width || 864;
  const height = opts.height || 1152;
  const aspectRatio = opts.aspectRatio || inferAspectRatio(width, height);
  const hasLongBackHair = opts.hasLongBackHair ?? Boolean(landmarks.hasLongBackHair);
  // Ensure `back_hair` spec is always resolvable if requested directly
  const allSpecs = getPrecisionPartSpecs(true, true, role === 'back_hair' ? true : hasLongBackHair);
  const spec: PartSpec =
    allSpecs.find((s) => s.role === role) || {
      role,
      id: `part_${role}_${Date.now()}`,
      name: role,
      group: 'accessory',
      zIndex: 80,
      depth: 0.4,
      followHead: 1.0,
      physicsWeight: 0.3,
      meshCols: 10,
      meshRows: 10,
      getPivot: (l) => l.headCenter,
      prompt: `Extract ONLY the ${role} part of this anime character onto a transparent background. ${STYLE_LOCK} ${AMODAL_GUARD} ${REGISTRATION_GUARD}`,
    };

  return extractSinglePartWithNB3(cfg, sourceImage, spec, landmarks, {
    aspectRatio,
    imageSize: opts.imageSize || '1K',
    width,
    height,
    customInstruction: opts.customInstruction,
    signal: opts.signal,
    transientRetries: opts.transientRetries ?? 0,
  });
}

export async function decomposeCharacterPipeline(
  cfg: GeminiConfig,
  sourceImage: string,
  options: DecomposeOptions,
  onProgress: ProgressCallback
): Promise<{ parts: RigPart[]; landmarks: AvatarLandmarks; cleanSourceUrl: string }> {
  const width = options.width || 864;
  const height = options.height || 1152;
  const aspectRatio = options.aspectRatio || inferAspectRatio(width, height);
  const imageSize = options.imageSize || '1K';
  const retainParts = options.retainPartsInReturn ?? true;
  const concurrency = Math.max(1, Math.min(3, options.concurrency ?? 2));
  const { imageModel, visionModel } = resolveModels(cfg);

  const isFast = options.mode === 'fast-layered';

  onProgress({
    step: 1,
    totalSteps: isFast ? 10 : 30,
    stage: 'landmarks',
    message: `正在使用 ${visionModel} 识别面部五官、耳鼻、发型结构与颈部锚点...`,
  });

  const { landmarks, hasTwinTails, hasLongBackHair, hasAhoge } = await detectCharacterLandmarks(
    cfg,
    sourceImage,
    options.signal
  );
  const allPrecisionSpecs = getPrecisionPartSpecs(hasTwinTails, hasAhoge, hasLongBackHair);

  if (isFast) {
    const macroRoles = FAST_MACRO_ROLES.filter((role) => allPrecisionSpecs.some((s) => s.role === role));
    const faceQuickSpecs = allPrecisionSpecs.filter((s) => FAST_FACE_ROLES.includes(s.role));

    const totalSteps = 3 + faceQuickSpecs.length;
    onProgress({
      step: 2,
      totalSteps,
      stage: 'landmarks_done',
      message: `锚点识别完成，正在调用 ${imageModel} 原生 4 层结构拆解...`,
      landmarks,
    });

    const parts: RigPart[] = [];
    const emittedRoles = new Set<PartRole>();
    try {
      const nativeParts = await extractNative4LayersWithNB3(cfg, sourceImage, landmarks, {
        aspectRatio,
        imageSize,
        width,
        height,
        hasTwinTails,
        hasAhoge,
        hasLongBackHair,
        signal: options.signal,
      });
      for (const part of nativeParts) {
        emittedRoles.add(part.role);
        if (retainParts) parts.push(part);
        onProgress({
          step: 3,
          totalSteps,
          stage: 'part_ready',
          message: `原生多层拆解完成：${part.name}`,
          part,
        });
      }
    } catch (err) {
      // Do NOT swallow fatal key/auth/paid-tier errors into 16 more doomed subrequests!
      if (isAbortErr(err)) throw err;
      if (err instanceof GeminiApiError && err.fatal) throw err;
      console.warn('[NB3] Native 4-layer single call fell back to targeted extraction:', err);
    }

    const missingMacro = allPrecisionSpecs.filter(
      (s) => macroRoles.includes(s.role) && !emittedRoles.has(s.role)
    );
    const remainingSpecs = [...missingMacro, ...faceQuickSpecs];
    let doneCount = 3;
    const adjustedTotal = 3 + remainingSpecs.length;

    const extracted = await runInBatches(
      remainingSpecs,
      concurrency,
      async (spec, runSignal) => {
        const part = await extractSinglePartWithNB3(cfg, sourceImage, spec, landmarks, {
          aspectRatio,
          imageSize,
          width,
          height,
          signal: runSignal,
          transientRetries: 2,
        });
        doneCount++;
        onProgress({
          step: doneCount,
          totalSteps: adjustedTotal,
          stage: 'part_ready',
          message: `部件已拆出：${part.name}`,
          part,
        });
        return retainParts ? part : (null as unknown as RigPart);
      },
      options.signal
    );

    if (retainParts) {
      parts.push(...extracted.filter(Boolean));
      parts.sort((a, b) => a.zIndex - b.zIndex);
    }

    onProgress({
      step: adjustedTotal,
      totalSteps: adjustedTotal,
      stage: 'done',
      message: `极速拆件完成！共生成 ${emittedRoles.size + remainingSpecs.length} 个像素对齐 RGBA 图层`,
      done: true,
    });

    return { parts, landmarks, cleanSourceUrl: sourceImage };
  }

  // MODE 2: PRECISION-FACE (29+ commercial facial & hair anatomy)
  const totalSteps = allPrecisionSpecs.length + 2;
  onProgress({
    step: 2,
    totalSteps,
    stage: 'landmarks_done',
    message: `锚点识别完成，启动商业级高精面部全拆（${allPrecisionSpecs.length} 层：独立上下睫毛/双眼皮/饱满眼白/虹膜/口腔/双眉/发丝）...`,
    landmarks,
  });

  let completed = 2;
  const extracted = await runInBatches(
    allPrecisionSpecs,
    concurrency,
    async (spec, runSignal) => {
      const part = await extractSinglePartWithNB3(cfg, sourceImage, spec, landmarks, {
        aspectRatio,
        imageSize,
        width,
        height,
        signal: runSignal,
        transientRetries: 2,
      });
      completed++;
      onProgress({
        step: completed,
        totalSteps,
        stage: 'part_ready',
        message: `高精拆件完成 (${completed - 2}/${allPrecisionSpecs.length})：${part.name}`,
        part,
      });
      return retainParts ? part : (null as unknown as RigPart);
    },
    options.signal
  );

  const retained = retainParts ? extracted.filter(Boolean).sort((a, b) => a.zIndex - b.zIndex) : [];

  onProgress({
    step: totalSteps,
    totalSteps,
    stage: 'done',
    message: `高精面部全拆完成！共生成 ${allPrecisionSpecs.length} 个独立 RGBA Live2D 图层。`,
    done: true,
  });

  return { parts: retained, landmarks, cleanSourceUrl: sourceImage };
}

export async function regenerateSinglePart(
  cfg: GeminiConfig,
  sourceImage: string,
  role: PartRole,
  landmarks: AvatarLandmarks,
  opts: {
    width?: number;
    height?: number;
    imageSize?: '1K' | '2K';
    customInstruction?: string;
    hasLongBackHair?: boolean;
    signal?: AbortSignal;
  }
): Promise<RigPart> {
  return extractPartByRole(cfg, sourceImage, role, landmarks, {
    ...opts,
    transientRetries: 1,
  });
}

async function runInBatches<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, signal: AbortSignal) => Promise<R>,
  parentSignal?: AbortSignal
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const batchController = new AbortController();
  let firstError: unknown = null;
  let idx = 0;

  const onParentAbort = () => batchController.abort(parentSignal?.reason || createAbortError());
  if (parentSignal) {
    if (parentSignal.aborted) throw createAbortError();
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  async function next() {
    while (idx < items.length && !firstError && !batchController.signal.aborted) {
      const current = idx++;
      try {
        results[current] = await worker(items[current], batchController.signal);
      } catch (err) {
        if (!firstError) {
          firstError = err;
          batchController.abort(err);
        }
        return;
      }
    }
  }

  try {
    const runners = Array.from({ length: Math.min(concurrency, items.length) }, () => next());
    await Promise.all(runners);
    if (firstError) throw firstError;
    return results;
  } finally {
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}
