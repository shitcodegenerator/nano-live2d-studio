import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_VISION_MODEL,
  decomposeCharacterPipeline,
  detectCharacterLandmarks,
  extractNative4LayersWithNB3,
  extractPartByRole,
  generateCharacterWithNB3,
  getGeminiErrorMeta,
  inferAspectRatio,
  isolateCharacterBackground,
  planDecomposeSteps,
  regenerateSinglePart,
  resolveModels,
  testGeminiConnection,
  type DecomposeMode,
  type GeminiConfig,
} from '../server/nanoBanana';

interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  GEMINI_API_KEY?: string;
  IMAGE_MODEL?: string;
  VISION_MODEL?: string;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-gemini-api-key, x-image-model, x-vision-model',
};

function jsonResp(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS },
  });
}

function errorResp(err: unknown): Response {
  const meta = getGeminiErrorMeta(err);
  const httpStatus = meta.status >= 400 && meta.status <= 599 ? meta.status : 500;
  return jsonResp(
    {
      ok: false,
      error: meta.error,
      code: meta.code,
      retryable: meta.retryable,
      fatal: meta.fatal,
    },
    httpStatus
  );
}

function resolveCfg(req: Request, body: any, env: Env): GeminiConfig {
  const headerKey = req.headers.get('x-gemini-api-key') || '';
  return {
    apiKey: (body?.apiKey || headerKey || env.GEMINI_API_KEY || '').trim(),
    imageModel: (body?.imageModel || req.headers.get('x-image-model') || env.IMAGE_MODEL || '').trim(),
    visionModel: (body?.visionModel || req.headers.get('x-vision-model') || env.VISION_MODEL || '').trim(),
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return jsonResp({
        ok: true,
        provider: 'google-gemini-v1beta',
        cloud: true,
        orchestratedDecompose: true,
        hasServerKey: Boolean(env.GEMINI_API_KEY?.trim()),
        imageModel: env.IMAGE_MODEL?.trim() || DEFAULT_IMAGE_MODEL,
        visionModel: env.VISION_MODEL?.trim() || DEFAULT_VISION_MODEL,
      });
    }

    if (url.pathname === '/api/desktop/status' && request.method === 'GET') {
      return jsonResp({ running: false, cloud: true, overlayClients: 0 });
    }

    if (url.pathname === '/api/desktop/launch' && request.method === 'POST') {
      return jsonResp(
        {
          ok: false,
          error: '在线版不支持直接拉起本地桌宠，请下载开源仓库运行 npm run desktop，或直接使用下方「网页画中画 / OBS 透明源」。',
        },
        400
      );
    }

    if (url.pathname === '/api/desktop/close' && request.method === 'POST') {
      return jsonResp({ ok: true, running: false });
    }

    if (url.pathname === '/api/sync/push' && request.method === 'POST') {
      return jsonResp({ ok: true, clients: 0, cloud: true });
    }

    if (request.method !== 'POST') {
      return jsonResp({ error: 'Method not allowed' }, 405);
    }

    const body: any = await request.json().catch(() => ({}));
    const cfg = resolveCfg(request, body, env);

    if (!cfg.apiKey) {
      return jsonResp(
        {
          ok: false,
          error: '请先配置 Google Gemini API Key (gemini-nano-banana-3)',
          code: 'auth',
          retryable: false,
          fatal: true,
        },
        400
      );
    }

    try {
      if (url.pathname === '/api/test-connection') {
        return jsonResp(await testGeminiConnection(cfg, request.signal));
      }

      if (url.pathname === '/api/generate-character') {
        if (!body.prompt || typeof body.prompt !== 'string') {
          return jsonResp({ error: '请提供角色描述提示词', code: 'bad_request', retryable: false, fatal: true }, 400);
        }
        const res = await generateCharacterWithNB3(
          cfg,
          {
            prompt: body.prompt,
            referenceImage: body.referenceImage,
            aspectRatio: body.aspectRatio,
            imageSize: body.imageSize,
          },
          request.signal
        );
        return jsonResp(res);
      }

      // Single-step stateless decomposition routes (keeps Worker RAM < 15 MiB, CPU low, and avoids 50-subrequest limit!)
      if (url.pathname === '/api/decompose/isolate') {
        if (!body.imageUrl || typeof body.imageUrl !== 'string') {
          return jsonResp({ error: '缺少源图像 imageUrl', code: 'bad_request', retryable: false, fatal: true }, 400);
        }
        const aspectRatio = body.aspectRatio || inferAspectRatio(body.width, body.height);
        const imageUrl = await isolateCharacterBackground(
          cfg,
          body.imageUrl,
          aspectRatio,
          body.imageSize || '1K',
          request.signal
        );
        return jsonResp({ imageUrl });
      }

      if (url.pathname === '/api/decompose/landmarks') {
        if (!body.imageUrl || typeof body.imageUrl !== 'string') {
          return jsonResp({ error: '缺少源图像 imageUrl', code: 'bad_request', retryable: false, fatal: true }, 400);
        }
        const mode: DecomposeMode = body.mode === 'fast-layered' ? 'fast-layered' : 'precision-face';
        const detected = await detectCharacterLandmarks(cfg, body.imageUrl, request.signal);
        const plan = planDecomposeSteps(mode, {
          hasTwinTails: detected.hasTwinTails,
          hasAhoge: detected.hasAhoge,
          hasLongBackHair: detected.hasLongBackHair,
        });
        const models = resolveModels(cfg);
        return jsonResp({
          ...detected,
          plan,
          imageModel: models.imageModel,
          visionModel: models.visionModel,
        });
      }

      if (url.pathname === '/api/decompose/native-4layer') {
        if (!body.imageUrl || !body.landmarks) {
          return jsonResp(
            { error: '缺少参数 (imageUrl / landmarks)', code: 'bad_request', retryable: false, fatal: true },
            400
          );
        }
        const parts = await extractNative4LayersWithNB3(cfg, body.imageUrl, body.landmarks, {
          width: Number(body.width) || 864,
          height: Number(body.height) || 1152,
          aspectRatio: body.aspectRatio,
          imageSize: body.imageSize || '1K',
          hasTwinTails: body.hasTwinTails,
          hasAhoge: body.hasAhoge,
          hasLongBackHair: body.hasLongBackHair,
          signal: request.signal,
        });
        return jsonResp({ parts });
      }

      if (url.pathname === '/api/decompose/part') {
        if (!body.imageUrl || !body.role || !body.landmarks) {
          return jsonResp(
            { error: '缺少参数 (imageUrl / role / landmarks)', code: 'bad_request', retryable: false, fatal: true },
            400
          );
        }
        const part = await extractPartByRole(cfg, body.imageUrl, body.role, body.landmarks, {
          width: Number(body.width) || 864,
          height: Number(body.height) || 1152,
          aspectRatio: body.aspectRatio,
          imageSize: body.imageSize || '1K',
          hasLongBackHair: body.hasLongBackHair,
          customInstruction: body.customInstruction,
          signal: request.signal,
          transientRetries: 0,
        });
        return jsonResp({ part });
      }

      if (url.pathname === '/api/regenerate-part') {
        if (!body.sourceImageUrl || !body.role || !body.landmarks) {
          return jsonResp(
            { error: '缺少重绘参数 (sourceImageUrl / role / landmarks)', code: 'bad_request', retryable: false, fatal: true },
            400
          );
        }
        const part = await regenerateSinglePart(cfg, body.sourceImageUrl, body.role, body.landmarks, {
          width: body.width,
          height: body.height,
          imageSize: body.imageSize,
          customInstruction: body.customInstruction,
          signal: request.signal,
        });
        return jsonResp({ part });
      }

      // Legacy SSE route kept for backwards compatibility (hardened: no 30-image RAM retention + cancel abort!)
      if (url.pathname === '/api/decompose') {
        if (!body.imageUrl || typeof body.imageUrl !== 'string') {
          return jsonResp({ error: '缺少源图像 imageUrl', code: 'bad_request', retryable: false, fatal: true }, 400);
        }
        const encoder = new TextEncoder();
        const streamAbort = new AbortController();
        request.signal?.addEventListener('abort', () => streamAbort.abort(), { once: true });

        const stream = new ReadableStream({
          async start(controller) {
            let closed = false;
            const send = (payload: Record<string, unknown>) => {
              if (closed || streamAbort.signal.aborted) return;
              try {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
              } catch {
                closed = true;
                streamAbort.abort();
              }
            };
            try {
              let workingImage = body.imageUrl;
              const aspectRatio = inferAspectRatio(body.width, body.height);
              const { imageModel } = resolveModels(cfg);
              if (body.removeBgFirst) {
                send({
                  step: 0,
                  totalSteps: body.mode === 'fast-layered' ? 10 : 22,
                  stage: 'isolate',
                  message: `正在调用 ${imageModel} 进行原生透明 Alpha 抠图...`,
                });
                workingImage = await isolateCharacterBackground(
                  cfg,
                  body.imageUrl,
                  aspectRatio,
                  body.imageSize || '1K',
                  streamAbort.signal
                );
              }
              const result = await decomposeCharacterPipeline(
                cfg,
                workingImage,
                {
                  mode: (body.mode as DecomposeMode) || 'precision-face',
                  imageSize: body.imageSize || '1K',
                  aspectRatio,
                  width: Number(body.width) || 864,
                  height: Number(body.height) || 1152,
                  retainPartsInReturn: false,
                  concurrency: 2,
                  signal: streamAbort.signal,
                },
                (ev) => send(ev)
              );
              send({
                stage: 'complete',
                done: true,
                streamedOnly: true,
                landmarks: result.landmarks,
                cleanSourceUrl: result.cleanSourceUrl,
              });
            } catch (err) {
              const meta = getGeminiErrorMeta(err);
              send({
                stage: 'error',
                error: meta.error,
                code: meta.code,
                retryable: meta.retryable,
                fatal: meta.fatal,
                done: true,
              });
            } finally {
              if (!closed) {
                closed = true;
                try {
                  controller.close();
                } catch {
                  // already closed
                }
              }
            }
          },
          cancel() {
            streamAbort.abort();
          },
        });

        return new Response(stream, {
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            ...CORS_HEADERS,
          },
        });
      }

      return jsonResp({ error: 'Unknown API route' }, 404);
    } catch (err) {
      return errorResp(err);
    }
  },
};
