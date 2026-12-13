import React, { useEffect, useRef } from 'react';
import {
  Camera,
  CameraSlash,
  Crosshair,
  Eye,
  EyeSlash,
  FileAudio,
  FlipHorizontal,
  Microphone,
  MicrophoneSlash,
  Pause,
  Play,
  SpinnerGap,
  Stop,
  VideoCamera,
  Waveform,
  X,
} from '@phosphor-icons/react';
import type { MocapSettings, MocapTelemetry } from '../types/rig';
import { useI18n } from '../i18n';

interface MocapPodProps {
  open: boolean;
  darkUi: boolean;
  mocapSettings: MocapSettings;
  telemetry: MocapTelemetry;
  audioFileName: string | null;
  audioFilePlaying: boolean;
  audioBarsRef: React.MutableRefObject<((bars: number[], vowel: string, level: number) => void) | null>;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  onClose: () => void;
  onToggleWebcam: () => void;
  onToggleAudio: () => void;
  onLoadAudioFile: (file: File) => void;
  onToggleAudioFilePlay: () => void;
  onStopAudioFile: () => void;
  onCalibrateNeutral: () => void;
  onUpdateMocapSettings: (patch: Partial<MocapSettings>) => void;
}

/**
 * Floating Picture-in-Picture Mocap Studio Pod anchored cleanly above the bottom dock.
 * Keeps the <video> node mounted even when collapsed so an active webcam stream never drops.
 * Also houses 5-vowel (A/I/U/E/O) real-time waveform visualizer and local audio file lip-sync!
 */
export const MocapPod: React.FC<MocapPodProps> = ({
  open,
  darkUi,
  mocapSettings,
  telemetry,
  audioFileName,
  audioFilePlaying,
  audioBarsRef,
  videoRef,
  overlayCanvasRef,
  onClose,
  onToggleWebcam,
  onToggleAudio,
  onLoadAudioFile,
  onToggleAudioFilePlay,
  onStopAudioFile,
  onCalibrateNeutral,
  onUpdateMocapSettings,
}) => {
  const { tr } = useI18n();
  const audioInputRef = useRef<HTMLInputElement>(null);
  const barRefs = useRef<Array<HTMLDivElement | null>>([]);
  const vowelSpanRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    audioBarsRef.current = (bars: number[], vowel: string) => {
      for (let i = 0; i < 12; i++) {
        const el = barRefs.current[i];
        if (!el) continue;
        const h = bars.length > i ? Math.max(12, Math.min(100, Math.round(bars[i] * 100))) : 12;
        el.style.height = `${h}%`;
      }
      if (vowelSpanRef.current) {
        vowelSpanRef.current.textContent = vowel === 'closed' ? '—' : vowel;
      }
    };
    return () => {
      audioBarsRef.current = null;
    };
  }, [audioBarsRef]);

  const panelCls = darkUi ? 'studio-panel-dark text-zinc-100' : 'studio-panel-light text-zinc-900';
  const subCls = darkUi ? 'text-zinc-400' : 'text-zinc-500';
  const chipIdle = darkUi
    ? 'bg-white/[0.06] border-white/10 text-zinc-200 hover:bg-white/12'
    : 'bg-zinc-900/[0.04] border-zinc-900/10 text-zinc-700 hover:bg-zinc-900/8';
  const chipActive = 'bg-orange-600 border-orange-600 text-white';
  const lipSyncLive = mocapSettings.audioLipSync || audioFilePlaying;

  return (
    <div
      className={`fixed bottom-[106px] left-4 z-30 w-[294px] rounded-2xl border p-3.5 transition-all duration-200 ${panelCls} ${
        open
          ? 'opacity-100 translate-y-0 pointer-events-auto'
          : 'opacity-0 translate-y-3 pointer-events-none'
      }`}
    >
      <div className="flex items-center justify-between mb-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <VideoCamera className="w-4 h-4 text-orange-600" weight="fill" />
          <span>{tr('本地 52-ARKit 面捕与口型', 'Local 52-ARKit & Lip-Sync')}</span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`font-mono-num text-[10px] font-semibold ${
              telemetry.active
                ? telemetry.faceDetected
                  ? 'text-emerald-500'
                  : 'text-orange-500'
                : subCls
            }`}
          >
            {telemetry.loading
              ? tr('载入中', 'Loading')
              : telemetry.active
              ? telemetry.faceDetected
                ? `${telemetry.fps} FPS`
                : tr('寻找人脸', 'No Face')
              : tr('待机', 'Idle')}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('收起面捕窗口', 'Close Mocap Pod')}
            className={`p-1 rounded-lg cursor-pointer ${
              darkUi ? 'text-zinc-400 hover:bg-white/10' : 'text-zinc-500 hover:bg-zinc-900/8'
            }`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Video & Landmark Point Cloud */}
      <div className="relative w-full aspect-[4/3] rounded-xl overflow-hidden bg-zinc-950 border border-white/10">
        <video
          ref={videoRef}
          playsInline
          muted
          className={`w-full h-full object-cover ${mocapSettings.mirror ? '-scale-x-100' : ''} ${
            mocapSettings.privacyMode || !telemetry.active ? 'opacity-0' : 'opacity-100'
          }`}
        />
        <canvas
          ref={overlayCanvasRef}
          className={`absolute inset-0 w-full h-full pointer-events-none ${
            telemetry.active ? 'opacity-100' : 'opacity-0'
          }`}
        />
        {!telemetry.active && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-zinc-400 text-[11px] gap-1.5 px-4 text-center">
            <CameraSlash className="w-6 h-6 opacity-60" />
            <span>{tr('100% 浏览器本地推理，视频永不上传', '100% local in-browser tracking · zero video upload')}</span>
          </div>
        )}
        {telemetry.active && telemetry.faceDetected && (
          <div className="absolute bottom-1.5 inset-x-1.5 flex items-center justify-between rounded-lg bg-zinc-950/75 px-2 py-0.5 font-mono-num text-[9.5px] text-zinc-200 backdrop-blur-xs pointer-events-none">
            <span>X {telemetry.headYaw >= 0 ? '+' : ''}{telemetry.headYaw.toFixed(0)}°</span>
            <span>Y {telemetry.headPitch >= 0 ? '+' : ''}{telemetry.headPitch.toFixed(0)}°</span>
            <span>Z {telemetry.headRoll >= 0 ? '+' : ''}{telemetry.headRoll.toFixed(0)}°</span>
          </div>
        )}
      </div>

      {telemetry.error && (
        <div className="mt-2 rounded-lg border border-orange-500/35 bg-orange-500/12 px-2.5 py-1.5 text-[11px] text-orange-600 dark:text-orange-300">
          {telemetry.error}
        </div>
      )}

      {/* Primary Webcam CTA */}
      <button
        type="button"
        onClick={onToggleWebcam}
        disabled={telemetry.loading}
        className={`mt-2.5 w-full inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition active:scale-[0.98] cursor-pointer whitespace-nowrap ${
          telemetry.active
            ? 'bg-zinc-800 hover:bg-zinc-700 text-white'
            : 'bg-orange-600 hover:bg-orange-700 text-white shadow-xs'
        }`}
      >
        {telemetry.loading ? (
          <>
            <SpinnerGap className="w-3.5 h-3.5 animate-spin" />
            {tr('正在加载 MediaPipe...', 'Loading MediaPipe...')}
          </>
        ) : telemetry.active ? (
          <>
            <CameraSlash className="w-3.5 h-3.5" />
            {tr('停止面捕', 'Stop Webcam')}
          </>
        ) : (
          <>
            <Camera className="w-3.5 h-3.5" weight="fill" />
            {tr('开启摄像头面捕', 'Start Face Tracking')}
          </>
        )}
      </button>

      {/* Quick Toggle Strip */}
      <div className="mt-2 grid grid-cols-4 gap-1.5">
        <button
          type="button"
          onClick={() => onUpdateMocapSettings({ privacyMode: !mocapSettings.privacyMode })}
          className={`flex flex-col items-center justify-center gap-0.5 rounded-lg border py-1.5 text-[10px] font-medium transition cursor-pointer ${
            mocapSettings.privacyMode ? chipActive : chipIdle
          }`}
        >
          {mocapSettings.privacyMode ? <EyeSlash className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          {tr('隐私', 'Privacy')}
        </button>
        <button
          type="button"
          onClick={onCalibrateNeutral}
          className={`flex flex-col items-center justify-center gap-0.5 rounded-lg border py-1.5 text-[10px] font-medium transition cursor-pointer ${chipIdle}`}
        >
          <Crosshair className="w-3.5 h-3.5" />
          {tr('校准', 'Zero')}
        </button>
        <button
          type="button"
          onClick={() => onUpdateMocapSettings({ mirror: !mocapSettings.mirror })}
          className={`flex flex-col items-center justify-center gap-0.5 rounded-lg border py-1.5 text-[10px] font-medium transition cursor-pointer ${
            mocapSettings.mirror ? chipActive : chipIdle
          }`}
        >
          <FlipHorizontal className="w-3.5 h-3.5" />
          {tr('镜像', 'Mirror')}
        </button>
        <button
          type="button"
          onClick={onToggleAudio}
          className={`flex flex-col items-center justify-center gap-0.5 rounded-lg border py-1.5 text-[10px] font-medium transition cursor-pointer ${
            mocapSettings.audioLipSync ? chipActive : chipIdle
          }`}
        >
          {mocapSettings.audioLipSync ? <Microphone className="w-3.5 h-3.5" /> : <MicrophoneSlash className="w-3.5 h-3.5" />}
          {tr('麦音捕', 'Mic')}
        </button>
      </div>

      {/* 5-Vowel Real-Time Lip-Sync Waveform & Local Audio File Player (#14) */}
      <div
        className={`mt-2.5 rounded-xl border px-2.5 py-2 ${
          darkUi ? 'bg-white/[0.04] border-white/10' : 'bg-zinc-900/[0.03] border-zinc-900/10'
        }`}
      >
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <Waveform className={`w-3.5 h-3.5 shrink-0 ${lipSyncLive ? 'text-orange-500' : subCls}`} />
            <span className="text-[10.5px] font-semibold truncate">
              {audioFileName || tr('5 元音口型波形', '5-Vowel Lip-Sync')}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <span
              ref={vowelSpanRef}
              title={tr('当前识别元音 (A/I/U/E/O)', 'Detected Vowel (A/I/U/E/O)')}
              className={`font-mono-num text-[10px] font-bold px-1.5 py-0.5 rounded ${
                lipSyncLive
                  ? 'bg-orange-600/20 text-orange-600 dark:text-orange-400'
                  : darkUi
                  ? 'bg-white/8 text-zinc-400'
                  : 'bg-zinc-900/6 text-zinc-500'
              }`}
            >
              —
            </span>
            <input
              ref={audioInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onLoadAudioFile(file);
                e.target.value = '';
              }}
            />
            {audioFileName ? (
              <>
                <button
                  type="button"
                  onClick={onToggleAudioFilePlay}
                  title={audioFilePlaying ? tr('暂停音频', 'Pause Audio') : tr('播放音频对口型', 'Play Audio Lip-Sync')}
                  className={`p-1 rounded-md border cursor-pointer ${chipIdle}`}
                >
                  {audioFilePlaying ? <Pause className="w-3 h-3" weight="fill" /> : <Play className="w-3 h-3" weight="fill" />}
                </button>
                <button
                  type="button"
                  onClick={onStopAudioFile}
                  title={tr('移除音频文件', 'Remove Audio File')}
                  className={`p-1 rounded-md border cursor-pointer ${chipIdle}`}
                >
                  <Stop className="w-3 h-3" weight="fill" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => audioInputRef.current?.click()}
                title={tr('上传本地 MP3/WAV 配音直接驱动口型', 'Upload local MP3/WAV audio for lip-sync')}
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium cursor-pointer ${chipIdle}`}
              >
                <FileAudio className="w-3 h-3" />
                {tr('音频文件', 'Audio')}
              </button>
            )}
          </div>
        </div>

        {/* 12-band zero-re-render real-time audio spectrum */}
        <div className="h-5 flex items-end gap-[3px] px-0.5">
          {Array.from({ length: 12 }).map((_, i) => (
            <div
              key={i}
              ref={(el) => {
                barRefs.current[i] = el;
              }}
              className={`flex-1 rounded-full transition-colors ${
                lipSyncLive ? 'bg-orange-500/85' : darkUi ? 'bg-white/15' : 'bg-zinc-900/15'
              }`}
              style={{ height: '12%' }}
            />
          ))}
        </div>
      </div>

      {/* One-Euro Smoothing & Gains */}
      <div className="mt-2.5 pt-2 border-t border-zinc-500/15 space-y-1.5 text-[10.5px]">
        <div className="flex items-center justify-between">
          <span className={`font-semibold ${subCls}`}>{tr('One-Euro 滤波与增益', 'One-Euro Filter & Gains')}</span>
          <button
            type="button"
            onClick={() => onUpdateMocapSettings({ showLandmarks: !mocapSettings.showLandmarks })}
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium cursor-pointer ${
              mocapSettings.showLandmarks ? 'bg-orange-600/15 text-orange-600 dark:text-orange-400' : subCls
            }`}
          >
            {tr('点云', 'Mesh')} {mocapSettings.showLandmarks ? tr('开', 'On') : tr('关', 'Off')}
          </button>
        </div>

        {[
          { k: 'smoothing' as const, label: tr('平滑度', 'Smoothing'), min: 0.05, max: 0.9, step: 0.05 },
          { k: 'headGain' as const, label: tr('头部增益', 'Head Gain'), min: 0.5, max: 2.0, step: 0.05 },
          { k: 'expressionGain' as const, label: tr('表情增益', 'Expr Gain'), min: 0.5, max: 2.0, step: 0.05 },
        ].map((item) => (
          <div key={item.k}>
            <div className="flex justify-between mb-0.5">
              <span className={subCls}>{item.label}</span>
              <span className="font-mono-num">{mocapSettings[item.k].toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={item.min}
              max={item.max}
              step={item.step}
              value={mocapSettings[item.k]}
              onChange={(e) => onUpdateMocapSettings({ [item.k]: parseFloat(e.target.value) })}
              className="studio-slider w-full"
            />
          </div>
        ))}
      </div>
    </div>
  );
};
