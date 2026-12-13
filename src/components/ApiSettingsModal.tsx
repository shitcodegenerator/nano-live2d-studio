import React, { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Loader2, ShieldCheck, X, AlertCircle } from 'lucide-react';
import {
  DEFAULT_API_CONFIG,
  loadApiConfig,
  saveApiConfig,
  testConnectionApi,
  type StoredApiConfig,
} from '../services/api';
import { useI18n } from '../i18n';

interface ApiSettingsModalProps {
  open: boolean;
  hasServerKey: boolean;
  onClose: () => void;
  onSaved: () => void;
}

export const ApiSettingsModal: React.FC<ApiSettingsModalProps> = ({
  open,
  hasServerKey,
  onClose,
  onSaved,
}) => {
  const { tr } = useI18n();
  const [cfg, setCfg] = useState<StoredApiConfig>(DEFAULT_API_CONFIG);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    if (open) {
      setCfg(loadApiConfig());
      setTestResult(null);
    }
  }, [open]);

  if (!open) return null;

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testConnectionApi(cfg);
      if (res.ok) {
        setTestResult({ ok: true, msg: res.message || `${tr('连接成功', 'Connected')} (${res.latencyMs}ms)` });
      } else {
        setTestResult({ ok: false, msg: res.error || tr('连接失败', 'Connection failed') });
      }
    } catch (err: any) {
      setTestResult({ ok: false, msg: err?.message || tr('网络请求失败', 'Network error') });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    saveApiConfig(cfg);
    onSaved();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-orange-600 text-white flex items-center justify-center">
              <KeyRound className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold">{tr('Google 官方 Gemini API 设置', 'Google Gemini API Settings')}</h3>
              <p className="text-[11px] text-slate-500">
                {tr(
                  '仅对接官方 Gemini API（v1beta Interactions · Nano Banana 3）',
                  'Official Google Gemini API (v1beta Interactions · Nano Banana 3)'
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {hasServerKey && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 flex items-center gap-2 text-xs text-emerald-800">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              {tr(
                '服务端 .env 已配置 GEMINI_API_KEY，留空下方密钥即可直接使用服务端密钥。',
                'Server .env has GEMINI_API_KEY configured. Leave the field blank to use the server key.'
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold mb-1.5">Google Gemini API Key</label>
            <input
              type="password"
              value={cfg.apiKey}
              onChange={(e) => setCfg((c) => ({ ...c, apiKey: e.target.value }))}
              placeholder={hasServerKey ? tr('留空将使用服务端 .env 中的密钥', 'Leave blank to use server .env key') : 'AIzaSy...'}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num focus:border-orange-500 focus:outline-none"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              {tr('密钥仅保存在你的浏览器 localStorage 中（BYOK），从 ', 'Stored strictly in browser localStorage (BYOK). Get a key from ')}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noreferrer"
                className="text-orange-600 hover:underline"
              >
                Google AI Studio
              </a>
              {tr(' 获取。', '.')}
            </p>
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 flex items-start gap-2 text-[11.5px] leading-relaxed text-amber-900">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              {tr(
                '重要说明：gemini-nano-banana-3（立绘生成与高精拆件）仅支持已在 Google AI Studio 绑定计费的 Paid Tier API Key。免费层 Key 虽可通过下方文本连通性测试，但执行生图/拆件会返回 429 额度为 0。',
                'Note: gemini-nano-banana-3 (art generation & layer decomposition) requires a Paid Tier Gemini API Key with billing enabled in Google AI Studio. Free-tier keys pass the text connection check below but return HTTP 429 (quota limit 0) on image generation.'
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold mb-1.5">{tr('图像拆件模型', 'Image Decomposition Model')}</label>
              <input
                type="text"
                value={cfg.imageModel}
                onChange={(e) => setCfg((c) => ({ ...c, imageModel: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num focus:border-orange-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1.5">{tr('视觉锚点模型', 'Vision Landmark Model')}</label>
              <input
                type="text"
                value={cfg.visionModel}
                onChange={(e) => setCfg((c) => ({ ...c, visionModel: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num focus:border-orange-500 focus:outline-none"
              />
            </div>
          </div>

          {testResult && (
            <div
              className={`rounded-xl border p-3 flex items-center gap-2 text-xs ${
                testResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-orange-200 bg-orange-50 text-orange-800'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-orange-600 shrink-0" />
              )}
              <span>{testResult.msg}</span>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 px-3.5 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {tr('测试连通性', 'Test Connection')}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-200/70 cursor-pointer"
            >
              {tr('取消', 'Cancel')}
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="rounded-lg bg-orange-600 hover:bg-orange-700 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              {tr('保存设置', 'Save Settings')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
