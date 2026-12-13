import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_VISION_MODEL,
  decomposeCharacterPipeline,
  detectCharacterLandmarks,
  extractNative4LayersWithNB3,
  extractPartByRole,
  formatGeminiError,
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
} from './nanoBanana.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

function resolveRequestConfig(req: express.Request): GeminiConfig {
  const body = req.body || {};
  const headerKey = (req.headers['x-gemini-api-key'] as string) || '';
  const apiKey = (body.apiKey || headerKey || process.env.GEMINI_API_KEY || '').trim();
  return {
    apiKey,
    imageModel: (body.imageModel || (req.headers['x-image-model'] as string) || process.env.IMAGE_MODEL || '').trim(),
    visionModel: (body.visionModel || (req.headers['x-vision-model'] as string) || process.env.VISION_MODEL || '').trim(),
  };
}

function sendGeminiError(res: express.Response, err: unknown) {
  const meta = getGeminiErrorMeta(err);
  const httpStatus = meta.status >= 400 && meta.status <= 599 ? meta.status : 500;
  res.status(httpStatus).json({
    ok: false,
    error: meta.error,
    code: meta.code,
    retryable: meta.retryable,
    fatal: meta.fatal,
  });
}

function createReqAbortController(req: express.Request): AbortController {
  const ac = new AbortController();
  req.on('close', () => {
    if (!req.complete) ac.abort();
  });
  return ac;
}

app.get('/api/health', (_req, res) => {
  const hasServerKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  res.json({
    ok: true,
    provider: 'google-gemini-v1beta',
    orchestratedDecompose: true,
    hasServerKey,
    imageModel: process.env.IMAGE_MODEL?.trim() || DEFAULT_IMAGE_MODEL,
    visionModel: process.env.VISION_MODEL?.trim() || DEFAULT_VISION_MODEL,
  });
});

app.post('/api/test-connection', async (req, res) => {
  const ac = createReqAbortController(req);
  try {
    const cfg = resolveRequestConfig(req);
    if (!cfg.apiKey) {
      res.status(400).json({ ok: false, error: '请先填写 Google Gemini API Key', code: 'auth', retryable: false, fatal: true });
      return;
    }
    const result = await testGeminiConnection(cfg, ac.signal);
    res.json(result);
  } catch (err) {
    sendGeminiError(res, err);
  }
});

app.post('/api/generate-character', async (req, res) => {
  const ac = createReqAbortController(req);
  try {
    const cfg = resolveRequestConfig(req);
    if (!cfg.apiKey) {
      res.status(400).json({ error: '请先在右上角「API 设置」或 .env 中配置 GEMINI_API_KEY', code: 'auth', retryable: false, fatal: true });
      return;
    }
    const { prompt, referenceImage, aspectRatio, imageSize } = req.body || {};
    if (!prompt || typeof prompt !== 'string') {
      res.status(400).json({ error: '请提供角色描述提示词', code: 'bad_request', retryable: false, fatal: true });
      return;
    }
    const result = await generateCharacterWithNB3(
      cfg,
      {
        prompt,
        referenceImage,
        aspectRatio,
        imageSize,
      },
      ac.signal
    );
    res.json(result);
  } catch (err) {
    sendGeminiError(res, err);
  }
});

app.post('/api/decompose/isolate', async (req, res) => {
  const ac = createReqAbortController(req);
  try {
    const cfg = resolveRequestConfig(req);
    if (!cfg.apiKey) {
      res.status(400).json({ error: '请先配置 Google Gemini API Key (gemini-nano-banana-3)', code: 'auth', retryable: false, fatal: true });
      return;
    }
    const { imageUrl, aspectRatio, imageSize, width, height } = req.body || {};
    if (!imageUrl || typeof imageUrl !== 'string') {
      res.status(400).json({ error: '缺少源图像 imageUrl', code: 'bad_request', retryable: false, fatal: true });
      return;
    }
    const out = await isolateCharacterBackground(
      cfg,
      imageUrl,
      aspectRatio || inferAspectRatio(width, height),
      imageSize || '1K',
      ac.signal
    );
    res.json({ imageUrl: out });
  } catch (err) {
    sendGeminiError(res, err);
  }
});

app.post('/api/decompose/landmarks', async (req, res) => {
  const ac = createReqAbortController(req);
  try {
    const cfg = resolveRequestConfig(req);
    if (!cfg.apiKey) {
      res.status(400).json({ error: '请先配置 Google Gemini API Key (gemini-nano-banana-3)', code: 'auth', retryable: false, fatal: true });
      return;
    }
    const { imageUrl, mode } = req.body || {};
    if (!imageUrl || typeof imageUrl !== 'string') {
      res.status(400).json({ error: '缺少源图像 imageUrl', code: 'bad_request', retryable: false, fatal: true });
      return;
    }
    const normalizedMode: DecomposeMode = mode === 'fast-layered' ? 'fast-layered' : 'precision-face';
    const detected = await detectCharacterLandmarks(cfg, imageUrl, ac.signal);
    const plan = planDecomposeSteps(normalizedMode, {
      hasTwinTails: detected.hasTwinTails,
      hasAhoge: detected.hasAhoge,
      hasLongBackHair: detected.hasLongBackHair,
    });
    const models = resolveModels(cfg);
    res.json({ ...detected, plan, imageModel: models.imageModel, visionModel: models.visionModel });
  } catch (err) {
    sendGeminiError(res, err);
  }
});

app.post('/api/decompose/native-4layer', async (req, res) => {
  const ac = createReqAbortController(req);
  try {
    const cfg = resolveRequestConfig(req);
    if (!cfg.apiKey) {
      res.status(400).json({ error: '请先配置 Google Gemini API Key (gemini-nano-banana-3)', code: 'auth', retryable: false, fatal: true });
      return;
    }
    const { imageUrl, landmarks, width, height, aspectRatio, imageSize, hasTwinTails, hasAhoge, hasLongBackHair } =
      req.body || {};
    if (!imageUrl || !landmarks) {
      res.status(400).json({ error: '缺少参数 (imageUrl / landmarks)', code: 'bad_request', retryable: false, fatal: true });
      return;
    }
    const parts = await extractNative4LayersWithNB3(cfg, imageUrl, landmarks, {
      width: Number(width) || 864,
      height: Number(height) || 1152,
      aspectRatio,
      imageSize: imageSize || '1K',
      hasTwinTails,
      hasAhoge,
      hasLongBackHair,
      signal: ac.signal,
    });
    res.json({ parts });
  } catch (err) {
    sendGeminiError(res, err);
  }
});

app.post('/api/decompose/part', async (req, res) => {
  const ac = createReqAbortController(req);
  try {
    const cfg = resolveRequestConfig(req);
    if (!cfg.apiKey) {
      res.status(400).json({ error: '请先配置 Google Gemini API Key (gemini-nano-banana-3)', code: 'auth', retryable: false, fatal: true });
      return;
    }
    const { imageUrl, role, landmarks, width, height, aspectRatio, imageSize, hasLongBackHair, customInstruction } =
      req.body || {};
    if (!imageUrl || !role || !landmarks) {
      res.status(400).json({ error: '缺少参数 (imageUrl / role / landmarks)', code: 'bad_request', retryable: false, fatal: true });
      return;
    }
    const part = await extractPartByRole(cfg, imageUrl, role, landmarks, {
      width: Number(width) || 864,
      height: Number(height) || 1152,
      aspectRatio,
      imageSize: imageSize || '1K',
      hasLongBackHair,
      customInstruction,
      signal: ac.signal,
      transientRetries: 0,
    });
    res.json({ part });
  } catch (err) {
    sendGeminiError(res, err);
  }
});

app.post('/api/decompose', async (req, res) => {
  const cfg = resolveRequestConfig(req);
  if (!cfg.apiKey) {
    res.status(400).json({ error: '请先配置 Google Gemini API Key (gemini-nano-banana-3)', code: 'auth', retryable: false, fatal: true });
    return;
  }

  const { imageUrl, mode, imageSize, removeBgFirst, width, height } = req.body || {};
  if (!imageUrl || typeof imageUrl !== 'string') {
    res.status(400).json({ error: '缺少源图像 imageUrl', code: 'bad_request', retryable: false, fatal: true });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let closed = false;
  const ac = new AbortController();
  req.on('close', () => {
    closed = true;
    ac.abort();
  });

  const sendEvent = (payload: Record<string, unknown>) => {
    if (closed) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    let workingImage = imageUrl;
    const aspectRatio = inferAspectRatio(width, height);
    const { imageModel } = resolveModels(cfg);

    if (removeBgFirst) {
      sendEvent({
        step: 0,
        totalSteps: mode === 'fast-layered' ? 10 : 22,
        stage: 'isolate',
        message: `正在调用 ${imageModel} 进行原生透明 Alpha 通道抠图...`,
      });
      workingImage = await isolateCharacterBackground(cfg, imageUrl, aspectRatio, imageSize || '1K', ac.signal);
    }

    const result = await decomposeCharacterPipeline(
      cfg,
      workingImage,
      {
        mode: (mode as DecomposeMode) || 'precision-face',
        imageSize: imageSize || '1K',
        aspectRatio,
        width: Number(width) || 864,
        height: Number(height) || 1152,
        concurrency: 2,
        signal: ac.signal,
      },
      (ev) => sendEvent(ev)
    );

    sendEvent({
      stage: 'complete',
      done: true,
      parts: result.parts,
      landmarks: result.landmarks,
      cleanSourceUrl: result.cleanSourceUrl,
    });
  } catch (err) {
    const meta = getGeminiErrorMeta(err);
    sendEvent({
      stage: 'error',
      error: meta.error,
      code: meta.code,
      retryable: meta.retryable,
      fatal: meta.fatal,
      done: true,
    });
  } finally {
    if (!closed) res.end();
  }
});

app.post('/api/regenerate-part', async (req, res) => {
  const ac = createReqAbortController(req);
  try {
    const cfg = resolveRequestConfig(req);
    if (!cfg.apiKey) {
      res.status(400).json({ error: '请先配置 Google Gemini API Key', code: 'auth', retryable: false, fatal: true });
      return;
    }
    const { sourceImageUrl, role, landmarks, width, height, imageSize, customInstruction } = req.body || {};
    if (!sourceImageUrl || !role || !landmarks) {
      res.status(400).json({ error: '缺少重绘参数 (sourceImageUrl / role / landmarks)', code: 'bad_request', retryable: false, fatal: true });
      return;
    }
    const part = await regenerateSinglePart(cfg, sourceImageUrl, role, landmarks, {
      width,
      height,
      imageSize,
      customInstruction,
      signal: ac.signal,
    });
    res.json({ part });
  } catch (err) {
    sendGeminiError(res, err);
  }
});

// Cross-process 60 FPS live sync hub (Main Studio Tab -> Electron Desktop Pet & OBS Browser Source)
// Enables ONE single webcam/mic in the browser to drive BOTH the studio page AND Windows/macOS transparent desktop pet!
const overlaySyncClients = new Set<express.Response>();
const masterSyncClients = new Set<express.Response>();

let latestSyncState: {
  params: Record<string, unknown> | null;
  modelId: string | null;
  customModel: Record<string, unknown> | null;
  expression: string | null;
  hairAdjust: Record<string, { offsetX?: number; offsetY?: number; scale?: number }> | null;
  updatedAt: number;
} = {
  params: null,
  modelId: null,
  customModel: null,
  expression: null,
  hairAdjust: null,
  updatedAt: 0,
};

function notifyMastersOverlayCount() {
  const payload = `data: ${JSON.stringify({ type: 'overlay_count', count: overlaySyncClients.size })}\n\n`;
  for (const res of masterSyncClients) {
    try {
      res.write(payload);
    } catch {
      masterSyncClients.delete(res);
    }
  }
}

function broadcastToSet(set: Set<express.Response>, msg: Record<string, unknown>) {
  if (set.size === 0) return;
  const payload = `data: ${JSON.stringify(msg)}\n\n`;
  for (const res of set) {
    try {
      res.write(payload);
    } catch {
      set.delete(res);
    }
  }
}

function broadcastToOverlays(msg: Record<string, unknown>) {
  broadcastToSet(overlaySyncClients, msg);
}

function broadcastToMasters(msg: Record<string, unknown>) {
  broadcastToSet(masterSyncClients, msg);
}

app.get('/api/sync/stream', (req, res) => {
  const role = req.query.role === 'master' ? 'master' : 'overlay';
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  if (role === 'master') {
    masterSyncClients.add(res);
    res.write(`data: ${JSON.stringify({ type: 'overlay_count', count: overlaySyncClients.size })}\n\n`);
  } else {
    overlaySyncClients.add(res);
    notifyMastersOverlayCount();
    // Immediately hydrate newly opened desktop pet / OBS overlay with active model & hair adjustments
    if (latestSyncState.modelId) {
      res.write(
        `data: ${JSON.stringify({
          type: 'model',
          modelId: latestSyncState.modelId,
          customModel: latestSyncState.customModel,
        })}\n\n`
      );
    }
    if (latestSyncState.expression) {
      res.write(`data: ${JSON.stringify({ type: 'expression', id: latestSyncState.expression })}\n\n`);
    }
    if (latestSyncState.hairAdjust && latestSyncState.modelId) {
      res.write(
        `data: ${JSON.stringify({
          type: 'hair_adjust',
          modelId: latestSyncState.modelId,
          patches: latestSyncState.hairAdjust,
        })}\n\n`
      );
    }
    if (latestSyncState.params && Date.now() - latestSyncState.updatedAt < 1200) {
      res.write(`data: ${JSON.stringify({ type: 'params', params: latestSyncState.params })}\n\n`);
    }
  }

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    if (role === 'master') {
      masterSyncClients.delete(res);
    } else {
      overlaySyncClients.delete(res);
      notifyMastersOverlayCount();
    }
  });
});

app.post('/api/sync/push', (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false });
    return;
  }
  const type = body.type;
  const from = body.from === 'overlay' ? 'overlay' : 'master';
  if (type === 'params' && body.params) {
    latestSyncState.params = body.params;
    latestSyncState.updatedAt = Date.now();
    broadcastToOverlays({ type: 'params', params: body.params });
  } else if (type === 'params_stop') {
    latestSyncState.params = null;
    latestSyncState.updatedAt = 0;
    broadcastToOverlays({ type: 'params_stop' });
  } else if (type === 'expression' && typeof body.id === 'string') {
    latestSyncState.expression = body.id;
    if (from === 'overlay') broadcastToMasters({ type: 'expression', id: body.id });
    else broadcastToOverlays({ type: 'expression', id: body.id });
  } else if (type === 'motion' && typeof body.id === 'string') {
    if (from === 'overlay') broadcastToMasters({ type: 'motion', id: body.id });
    else broadcastToOverlays({ type: 'motion', id: body.id });
  } else if (type === 'model' && typeof body.modelId === 'string') {
    latestSyncState.modelId = body.modelId;
    latestSyncState.customModel = body.customModel || null;
    const msg = {
      type: 'model',
      modelId: body.modelId,
      customModel: body.customModel || null,
    };
    if (from === 'overlay') broadcastToMasters(msg);
    else broadcastToOverlays(msg);
  } else if (type === 'hair_adjust' && body.patches) {
    latestSyncState.hairAdjust = body.patches;
    broadcastToOverlays({
      type: 'hair_adjust',
      modelId: body.modelId || latestSyncState.modelId,
      patches: body.patches,
    });
  }
  res.json({ ok: true, clients: overlaySyncClients.size });
});

// Local cross-platform borderless transparent desktop avatar launcher (Electron: macOS / Windows / Linux)
let desktopChild: ChildProcess | null = null;

app.get('/api/desktop/status', (_req, res) => {
  res.json({
    running: Boolean(desktopChild && !desktopChild.killed),
    platform: process.platform,
    overlayClients: overlaySyncClients.size,
  });
});

app.post('/api/desktop/launch', (req, res) => {
  try {
    if (desktopChild && !desktopChild.killed) {
      res.json({ ok: true, running: true, message: '桌面透明人物窗口已在运行中' });
      return;
    }
    const projectRoot = path.resolve(__dirname, '..');
    const isWin = process.platform === 'win32';
    const electronBin = path.join(projectRoot, 'node_modules', '.bin', isWin ? 'electron.cmd' : 'electron');
    if (!fs.existsSync(electronBin)) {
      res.status(500).json({ ok: false, error: '未检测到本地 Electron，请先执行 npm install' });
      return;
    }
    const origin = typeof req.body?.origin === 'string' && req.body.origin.startsWith('http')
      ? req.body.origin
      : 'http://localhost:5173';
    const targetUrl = `${origin}/?overlay=1&bg=transparent&desktop=1`;

    desktopChild = spawn(electronBin, [path.join(projectRoot, 'desktop', 'main.cjs')], {
      cwd: projectRoot,
      env: { ...process.env, DESKTOP_URL: targetUrl },
      stdio: 'ignore',
      shell: isWin,
    });
    desktopChild.on('exit', () => {
      desktopChild = null;
    });
    const hotkey = process.platform === 'darwin' ? '⌘⇧L' : 'Ctrl+Shift+L';
    res.json({
      ok: true,
      running: true,
      message: `已启动无边框透明桌宠（${hotkey} 切换鼠标穿透，网页面捕自动同步）`,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: formatGeminiError(err, '启动桌面透明人物失败') });
  }
});

app.post('/api/desktop/close', (_req, res) => {
  if (desktopChild && !desktopChild.killed) {
    desktopChild.kill();
    desktopChild = null;
  }
  res.json({ ok: true, running: false });
});

// Production static files
const distDir = path.resolve(__dirname, '../dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const port = Number(process.env.PORT) || 3001;
app.listen(port, () => {
  console.log(`[NanoLive2D API] Listening on http://localhost:${port}`);
});
