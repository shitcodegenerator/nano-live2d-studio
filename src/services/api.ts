import type { AvatarLandmarks, DecomposeProgressEvent, PartRole, RigPart } from '../types/rig';

export interface StoredApiConfig {
  apiKey: string;
  imageModel: string;
  visionModel: string;
}

const STORAGE_KEY = 'nano_live2d_studio_gemini_cfg_v1';

export const DEFAULT_API_CONFIG: StoredApiConfig = {
  apiKey: '',
  imageModel: 'gemini-nano-banana-3',
  visionModel: 'gemini-4-hydrogen',
};

export class ApiRequestError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  fatal: boolean;

  constructor(
    message: string,
    opts: { status: number; code?: string; retryable?: boolean; fatal?: boolean }
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = opts.status;
    this.code = opts.code || 'unknown';
    this.retryable = Boolean(opts.retryable);
    this.fatal = opts.fatal ?? !this.retryable;
  }
}

export function loadApiConfig(): StoredApiConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_API_CONFIG };
    const parsed = JSON.parse(raw);
    return {
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      imageModel: typeof parsed.imageModel === 'string' && parsed.imageModel.trim()
        ? parsed.imageModel.trim()
        : DEFAULT_API_CONFIG.imageModel,
      visionModel: typeof parsed.visionModel === 'string' && parsed.visionModel.trim()
        ? parsed.visionModel.trim()
        : DEFAULT_API_CONFIG.visionModel,
    };
  } catch {
    return { ...DEFAULT_API_CONFIG };
  }
}

export function saveApiConfig(cfg: StoredApiConfig): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}

function buildHeaders(cfg: StoredApiConfig): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.apiKey.trim()) headers['x-gemini-api-key'] = cfg.apiKey.trim();
  if (cfg.imageModel.trim()) headers['x-image-model'] = cfg.imageModel.trim();
  if (cfg.visionModel.trim()) headers['x-vision-model'] = cfg.visionModel.trim();
  return headers;
}

function createAbortError(): Error {
  const err = new Error('已手动中止拆件任务');
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as any).name === 'AbortError');
}

async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await new Promise((r) => setTimeout(r, ms));
    return;
  }
  if (signal.aborted) throw createAbortError();
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Ensures relative asset URLs (e.g. built-in `/presets/re7-pro/source.png`) are converted
 * into base64 Data URLs before sending to backend Gemini APIs.
 */
export async function ensureImageDataUrl(urlOrDataUrl: string): Promise<string> {
  const trimmed = (urlOrDataUrl || '').trim();
  if (!trimmed || trimmed.startsWith('data:')) return trimmed;
  const res = await fetch(trimmed);
  if (!res.ok) {
    throw new Error(`无法读取源图像 (${res.status})，请重新上传立绘`);
  }
  const blob = await res.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('源图像编码失败'));
    reader.readAsDataURL(blob);
  });
}

async function postJsonApi<T>(
  endpoint: string,
  cfg: StoredApiConfig,
  body: Record<string, unknown>,
  signal?: AbortSignal
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: buildHeaders(cfg),
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw createAbortError();
    throw new ApiRequestError(
      err instanceof Error ? `网络请求失败：${err.message}` : '网络请求失败，请检查网络连接',
      { status: 503, code: 'network', retryable: true, fatal: false }
    );
  }

  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retryable =
      typeof json.retryable === 'boolean'
        ? json.retryable
        : res.status === 502 || res.status === 503 || res.status === 504;
    const fatal =
      typeof json.fatal === 'boolean'
        ? json.fatal
        : res.status === 400 || res.status === 401 || res.status === 402 || res.status === 403 || !retryable;
    throw new ApiRequestError(json.error || `请求失败 (HTTP ${res.status})`, {
      status: res.status,
      code: typeof json.code === 'string' ? json.code : undefined,
      retryable,
      fatal,
    });
  }
  return json as T;
}

const RETRY_DELAYS_MS = [3000, 8000, 15000];

async function withTransientRetry<T>(
  fn: () => Promise<T>,
  opts: {
    signal?: AbortSignal;
    onRetry?: (attempt: number, maxAttempts: number, delaySec: number, err: ApiRequestError) => void;
  }
): Promise<T> {
  let attempt = 0;
  while (true) {
    if (opts.signal?.aborted) throw createAbortError();
    try {
      return await fn();
    } catch (err) {
      if (isAbortError(err) || opts.signal?.aborted) throw createAbortError();
      const apiErr =
        err instanceof ApiRequestError
          ? err
          : new ApiRequestError(err instanceof Error ? err.message : String(err), {
              status: 500,
              retryable: false,
              fatal: true,
            });
      if (apiErr.fatal || !apiErr.retryable || attempt >= RETRY_DELAYS_MS.length) {
        throw apiErr;
      }
      const delayMs = RETRY_DELAYS_MS[attempt];
      attempt++;
      opts.onRetry?.(attempt, RETRY_DELAYS_MS.length, Math.round(delayMs / 1000), apiErr);
      await sleepAbortable(delayMs, opts.signal);
    }
  }
}

export async function checkApiHealth(): Promise<{
  ok: boolean;
  hasServerKey: boolean;
  hasKey: boolean;
  imageModel: string;
  visionModel: string;
}> {
  const local = loadApiConfig();
  const res = await fetch('/api/health');
  const json = await res.json();
  return {
    ok: Boolean(json.ok),
    hasServerKey: Boolean(json.hasServerKey),
    hasKey: Boolean(local.apiKey.trim() || json.hasServerKey),
    imageModel: local.imageModel || json.imageModel || DEFAULT_API_CONFIG.imageModel,
    visionModel: local.visionModel || json.visionModel || DEFAULT_API_CONFIG.visionModel,
  };
}

export async function testConnectionApi(cfg: StoredApiConfig): Promise<{
  ok: boolean;
  latencyMs?: number;
  message?: string;
  error?: string;
}> {
  const res = await fetch('/api/test-connection', {
    method: 'POST',
    headers: buildHeaders(cfg),
    body: JSON.stringify(cfg),
  });
  return res.json();
}

export async function generateCharacterApi(params: {
  prompt: string;
  referenceImage?: string;
  aspectRatio?: '3:4' | '1:1' | '2:3';
  imageSize?: '1K' | '2K';
}): Promise<{ imageUrl: string; model: string }> {
  const cfg = loadApiConfig();
  const referenceImage = params.referenceImage
    ? await ensureImageDataUrl(params.referenceImage)
    : undefined;
  return postJsonApi<{ imageUrl: string; model: string }>('/api/generate-character', cfg, {
    ...params,
    referenceImage,
  });
}

interface LandmarksPlanResponse {
  landmarks: AvatarLandmarks;
  hasTwinTails: boolean;
  hasLongBackHair: boolean;
  hasAhoge: boolean;
  imageModel: string;
  visionModel: string;
  plan: {
    mode: 'precision-face' | 'fast-layered';
    tryNative4Layer: boolean;
    macroRoles: PartRole[];
    specs: Array<{ id: string; role: PartRole; name: string; zIndex: number }>;
  };
}

/**
 * Orchestrates Live2D layer decomposition from the browser using lightweight stateless single-step
 * Worker APIs (`/api/decompose/isolate`, `/api/decompose/landmarks`, `/api/decompose/native-4layer`,
 * `/api/decompose/part`).
 *
 * Benefits on Cloudflare Workers Free:
 * - Worker RAM stays < 15 MiB (eliminates 128 MiB OOM crashes)
 * - Worker CPU stays minimal per step (eliminates 10 ms CPU limit kills)
 * - 1 upstream subrequest per Worker invocation (eliminates 50-subrequest limit)
 * - Immediate fail-fast on 401/402/403/Free-Tier 429, plus per-part exponential backoff on RPM 429 / 503
 */
export async function decomposeCharacterStreamApi(
  params: {
    imageUrl: string;
    mode: 'precision-face' | 'fast-layered';
    imageSize: '1K' | '2K';
    removeBgFirst: boolean;
    width: number;
    height: number;
  },
  onEvent: (ev: DecomposeProgressEvent) => void,
  signal?: AbortSignal
): Promise<{ parts: RigPart[]; landmarks: AvatarLandmarks; cleanSourceUrl: string }> {
  const cfg = loadApiConfig();
  let workingImage = await ensureImageDataUrl(params.imageUrl);
  const initialTotal = params.mode === 'fast-layered' ? 16 : 30;

  // Step 0: Optional transparent background isolation
  if (params.removeBgFirst) {
    onEvent({
      step: 0,
      totalSteps: initialTotal,
      stage: 'isolate',
      message: `正在调用 ${cfg.imageModel} 进行原生透明 Alpha 抠图...`,
    });
    const iso = await withTransientRetry(
      () =>
        postJsonApi<{ imageUrl: string }>(
          '/api/decompose/isolate',
          cfg,
          {
            imageUrl: workingImage,
            width: params.width,
            height: params.height,
            imageSize: params.imageSize,
          },
          signal
        ),
      {
        signal,
        onRetry: (attempt, max, delaySec) =>
          onEvent({
            step: 0,
            totalSteps: initialTotal,
            stage: 'isolate',
            message: `透明抠图遇到上游波动/限流，${delaySec}s 后自动重试 (${attempt}/${max})...`,
          }),
      }
    );
    workingImage = iso.imageUrl;
  }

  // Step 1: Vision landmark detection & step plan
  onEvent({
    step: 1,
    totalSteps: initialTotal,
    stage: 'landmarks',
    message: `正在使用 ${cfg.visionModel} 识别面部五官、耳鼻、发型结构与颈部锚点...`,
  });

  const lmRes = await withTransientRetry(
    () =>
      postJsonApi<LandmarksPlanResponse>(
        '/api/decompose/landmarks',
        cfg,
        {
          imageUrl: workingImage,
          mode: params.mode,
        },
        signal
      ),
    {
      signal,
      onRetry: (attempt, max, delaySec) =>
        onEvent({
          step: 1,
          totalSteps: initialTotal,
          stage: 'landmarks',
          message: `锚点识别遇到上游波动，${delaySec}s 后自动重试 (${attempt}/${max})...`,
        }),
    }
  );

  const { landmarks, hasTwinTails, hasLongBackHair, hasAhoge, plan } = lmRes;
  const collectedParts: RigPart[] = [];
  const emittedRoles = new Set<PartRole>();
  let remainingSpecs = [...plan.specs];
  let totalSteps = plan.specs.length + 2;
  let completedStep = 2;

  // Step 2 (fast-layered only): Try native 4-layer single-call macro split first
  if (plan.tryNative4Layer) {
    onEvent({
      step: 2,
      totalSteps,
      stage: 'landmarks_done',
      message: `锚点识别完成，正在调用 ${lmRes.imageModel || cfg.imageModel} 原生 4 层结构拆解...`,
      landmarks,
    });

    try {
      const nativeRes = await withTransientRetry(
        () =>
          postJsonApi<{ parts: RigPart[] }>(
            '/api/decompose/native-4layer',
            cfg,
            {
              imageUrl: workingImage,
              landmarks,
              width: params.width,
              height: params.height,
              imageSize: params.imageSize,
              hasTwinTails,
              hasAhoge,
              hasLongBackHair,
            },
            signal
          ),
        {
          signal,
          onRetry: (attempt, max, delaySec) =>
            onEvent({
              step: 2,
              totalSteps,
              stage: 'landmarks_done',
              message: `原生 4 层拆解触发限流/波动，${delaySec}s 后重试 (${attempt}/${max})...`,
            }),
        }
      );

      for (const part of nativeRes.parts || []) {
        emittedRoles.add(part.role);
        collectedParts.push(part);
        onEvent({
          step: 3,
          totalSteps,
          stage: 'part_ready',
          message: `原生多层拆解完成：${part.name}`,
          part,
        });
      }
      completedStep = 3;
      remainingSpecs = plan.specs.filter((s) => !emittedRoles.has(s.role));
      totalSteps = 3 + remainingSpecs.length;
    } catch (err) {
      // Fail-fast immediately on auth / billing / Free-Tier 429 / abort!
      if (isAbortError(err) || (err instanceof ApiRequestError && err.fatal)) {
        throw err;
      }
      // Only fall back to individual extraction on non-fatal model format mismatch
      remainingSpecs = [...plan.specs];
      totalSteps = 2 + remainingSpecs.length;
    }
  } else {
    onEvent({
      step: 2,
      totalSteps,
      stage: 'landmarks_done',
      message: `锚点识别完成，启动商业级高精面部全拆（${remainingSpecs.length} 层，安全并发队列 + 断点自动重试）...`,
      landmarks,
    });
  }

  // Step 3: Browser-orchestrated concurrency-2 extraction with shared fail-fast & per-part backoff
  const CONCURRENCY = 2;
  const queueController = new AbortController();
  const onParentAbort = () => queueController.abort();
  if (signal) {
    if (signal.aborted) throw createAbortError();
    signal.addEventListener('abort', onParentAbort, { once: true });
  }

  let queueIndex = 0;
  let firstError: unknown = null;
  let finishedParts = 0;
  const partTotal = remainingSpecs.length;

  const runWorker = async () => {
    while (queueIndex < remainingSpecs.length && !firstError && !queueController.signal.aborted) {
      const spec = remainingSpecs[queueIndex++];
      try {
        const res = await withTransientRetry(
          () =>
            postJsonApi<{ part: RigPart }>(
              '/api/decompose/part',
              cfg,
              {
                imageUrl: workingImage,
                role: spec.role,
                landmarks,
                width: params.width,
                height: params.height,
                imageSize: params.imageSize,
                hasLongBackHair,
              },
              queueController.signal
            ),
          {
            signal: queueController.signal,
            onRetry: (attempt, max, delaySec) =>
              onEvent({
                step: completedStep + finishedParts,
                totalSteps,
                stage: 'retrying',
                message: `「${spec.name}」遇到限流/上游波动，${delaySec}s 后自动重试 (${attempt}/${max})...`,
              }),
          }
        );

        finishedParts++;
        collectedParts.push(res.part);
        onEvent({
          step: completedStep + finishedParts,
          totalSteps,
          stage: 'part_ready',
          message: `拆件完成 (${finishedParts}/${partTotal})：${res.part.name}`,
          part: res.part,
        });
      } catch (err) {
        if (!firstError) {
          firstError = err;
          queueController.abort();
        }
        return;
      }
    }
  };

  try {
    const runners = Array.from({ length: Math.min(CONCURRENCY, remainingSpecs.length) }, () => runWorker());
    await Promise.all(runners);
    if (firstError) throw firstError;
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
  }

  collectedParts.sort((a, b) => a.zIndex - b.zIndex);

  onEvent({
    step: totalSteps,
    totalSteps,
    stage: 'done',
    message: `全部拆件完成！共生成 ${collectedParts.length} 个独立 RGBA Live2D 图层。`,
    done: true,
  });

  return {
    parts: collectedParts,
    landmarks,
    cleanSourceUrl: workingImage,
  };
}

export async function regeneratePartApi(params: {
  sourceImageUrl: string;
  role: PartRole;
  landmarks: AvatarLandmarks;
  width: number;
  height: number;
  customInstruction?: string;
}): Promise<{ part: RigPart }> {
  const cfg = loadApiConfig();
  const normalizedSource = await ensureImageDataUrl(params.sourceImageUrl);
  return postJsonApi<{ part: RigPart }>('/api/regenerate-part', cfg, {
    ...params,
    sourceImageUrl: normalizedSource,
  });
}
