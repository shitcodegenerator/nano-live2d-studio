import type { VowelId } from '../types/rig';

export interface LipSyncSample {
  open: number;
  form: number; // -1..1 (smile/wide I/E vs neutral/frown)
  funnel: number; // 0..1 (O rounding)
  pucker: number; // 0..1 (U pucker)
  vowel: VowelId;
  level: number; // 0..1 normalized meter
  bars: number[]; // 12-band real-time waveform bars [0..1]
}

/**
 * Real-time Web Audio API 5-Vowel (A/I/U/E/O) Lip-Sync Analyzer.
 * Supports BOTH:
 * 1) Live Microphone input (`start()` / `stop()`)
 * 2) Local Audio File playback (`.mp3` / `.wav` / `.m4a` / `.ogg`) routed through the same
 *    AnalyserNode + speakers (`loadAudioFile()` / `playFile()` / `pauseFile()` / `stopFile()`).
 * Uses multi-band formant energy ratios (F1 200-850Hz, F2 850-2600Hz, F3 2600-5600Hz) to drive
 * natural vowel articulation (`mouthOpenY`, `mouthForm`, `mouthFunnel`, `mouthPucker`) + 12 waveform bars.
 */
export class AudioLipSyncAnalyzer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;

  // Local audio file playback state
  private audioEl: HTMLAudioElement | null = null;
  private fileSource: MediaElementAudioSourceNode | null = null;
  private fileObjectUrl: string | null = null;
  private fileName: string | null = null;
  private filePlaying = false;
  private onFileStateChange: ((playing: boolean, name: string | null) => void) | null = null;

  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private smoothOpen = 0;
  private smoothForm = 0.25;
  private smoothFunnel = 0;
  private smoothPucker = 0;
  private smoothBars: number[] = new Array(12).fill(0);
  private micRunning = false;

  public setFileStateListener(cb: ((playing: boolean, name: string | null) => void) | null): void {
    this.onFileStateChange = cb;
  }

  private ensureAudioContext(): { ctx: AudioContext; analyser: AnalyserNode } {
    if (!this.ctx) {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (!this.analyser) {
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.52;
      this.timeData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    }
    return { ctx: this.ctx, analyser: this.analyser };
  }

  public async start(): Promise<void> {
    this.stopMic();
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前浏览器不支持麦克风访问');
    }
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    const { ctx, analyser } = this.ensureAudioContext();
    this.micSource = ctx.createMediaStreamSource(this.stream);
    this.micSource.connect(analyser);
    this.micRunning = true;
  }

  public stopMic(): void {
    this.micRunning = false;
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (!this.filePlaying) {
      this.resetSmoothing();
    }
  }

  public stop(): void {
    this.stopMic();
    this.stopFile();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
    this.timeData = null;
    this.freqData = null;
    this.resetSmoothing();
  }

  private resetSmoothing(): void {
    this.smoothOpen = 0;
    this.smoothForm = 0.25;
    this.smoothFunnel = 0;
    this.smoothPucker = 0;
    this.smoothBars.fill(0);
  }

  public async loadAudioFile(file: File): Promise<void> {
    this.stopFile();
    const { ctx, analyser } = this.ensureAudioContext();
    if (this.fileObjectUrl) {
      URL.revokeObjectURL(this.fileObjectUrl);
      this.fileObjectUrl = null;
    }
    const url = URL.createObjectURL(file);
    this.fileObjectUrl = url;
    this.fileName = file.name;

    const el = new Audio();
    el.src = url;
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    el.onended = () => {
      this.filePlaying = false;
      this.onFileStateChange?.(false, this.fileName);
    };
    el.onpause = () => {
      this.filePlaying = false;
      this.onFileStateChange?.(false, this.fileName);
    };
    el.onplay = () => {
      this.filePlaying = true;
      this.onFileStateChange?.(true, this.fileName);
    };

    this.audioEl = el;
    this.fileSource = ctx.createMediaElementSource(el);
    this.fileSource.connect(analyser);
    this.fileSource.connect(ctx.destination);

    await el.play();
    this.filePlaying = true;
    this.onFileStateChange?.(true, this.fileName);
  }

  public async toggleFilePlayback(): Promise<void> {
    if (!this.audioEl) return;
    if (this.ctx?.state === 'suspended') {
      await this.ctx.resume();
    }
    if (this.audioEl.paused) {
      if (this.audioEl.ended) this.audioEl.currentTime = 0;
      await this.audioEl.play();
    } else {
      this.audioEl.pause();
    }
  }

  public stopFile(): void {
    this.filePlaying = false;
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.src = '';
      this.audioEl = null;
    }
    if (this.fileSource) {
      try {
        this.fileSource.disconnect();
      } catch {
        // ignore
      }
      this.fileSource = null;
    }
    if (this.fileObjectUrl) {
      URL.revokeObjectURL(this.fileObjectUrl);
      this.fileObjectUrl = null;
    }
    this.fileName = null;
    this.onFileStateChange?.(false, null);
  }

  public isRunning(): boolean {
    return this.micRunning || this.filePlaying;
  }

  public isMicRunning(): boolean {
    return this.micRunning;
  }

  public isFilePlaying(): boolean {
    return this.filePlaying;
  }

  public getFileName(): string | null {
    return this.fileName;
  }

  public sample(): LipSyncSample {
    if (!this.isRunning() || !this.analyser || !this.timeData || !this.freqData || !this.ctx) {
      return {
        open: 0,
        form: 0.25,
        funnel: 0,
        pucker: 0,
        vowel: 'closed',
        level: 0,
        bars: this.smoothBars.map(() => 0),
      };
    }

    this.analyser.getByteTimeDomainData(this.timeData);
    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const v = (this.timeData[i] - 128) / 128;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / this.timeData.length);
    const targetOpen = Math.max(0, Math.min(1, (rms - 0.014) * 7.2));
    this.smoothOpen += (targetOpen - this.smoothOpen) * 0.42;

    // Multi-band formant approximation (F1 / F2 / F3) for authentic A / I / U / E / O lip-sync
    this.analyser.getByteFrequencyData(this.freqData);
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const bandEnergy = (loHz: number, hiHz: number) => {
      const i0 = Math.max(1, Math.floor(loHz / binHz));
      const i1 = Math.min(this.freqData!.length - 1, Math.ceil(hiHz / binHz));
      let sum = 0;
      for (let i = i0; i <= i1; i++) sum += this.freqData![i];
      return sum / Math.max(1, i1 - i0 + 1);
    };

    const eLow = bandEnergy(180, 480); // U / O fundamental & low F1
    const eF1 = bandEnergy(480, 950); // A / O open-jaw F1
    const eF2 = bandEnergy(950, 2400); // E / I mid-high F2
    const eF3 = bandEnergy(2400, 5200); // I / S / bright fricatives
    const total = Math.max(1, eLow + eF1 + eF2 + eF3);

    const rLow = eLow / total;
    const rF1 = eF1 / total;
    const rF2 = eF2 / total;
    const rHigh = (eF2 + eF3) / total;

    let vowel: VowelId = 'closed';
    let targetForm = 0.25;
    let targetFunnel = 0;
    let targetPucker = 0;

    if (this.smoothOpen > 0.07) {
      if (rLow > 0.40 && rHigh < 0.30) {
        // U: low-dominated, compact rounded pucker
        vowel = 'U';
        targetForm = -0.18;
        targetFunnel = 0.36;
        targetPucker = 0.82;
      } else if (rF1 > 0.31 && rLow > 0.26 && rHigh < 0.36) {
        // O: open rounded funnel
        vowel = 'O';
        targetForm = -0.05;
        targetFunnel = 0.88;
        targetPucker = 0.28;
      } else if (rHigh > 0.44 && rF1 < 0.28) {
        // I: wide bright smile
        vowel = 'I';
        targetForm = 0.86;
        targetFunnel = 0;
        targetPucker = 0;
      } else if (rF2 > 0.28 && rF1 >= 0.24) {
        // E: medium-wide open
        vowel = 'E';
        targetForm = 0.58;
        targetFunnel = 0.06;
        targetPucker = 0;
      } else {
        // A: wide open jaw
        vowel = 'A';
        targetForm = 0.22;
        targetFunnel = 0.08;
        targetPucker = 0;
      }
    }

    const alpha = 0.30;
    this.smoothForm += (targetForm - this.smoothForm) * alpha;
    this.smoothFunnel += (targetFunnel - this.smoothFunnel) * alpha;
    this.smoothPucker += (targetPucker - this.smoothPucker) * alpha;

    // 12-bar log-spaced live waveform spectrum for UI meter
    const barCount = 12;
    const maxBin = Math.min(this.freqData.length - 1, Math.ceil(4800 / binHz));
    for (let b = 0; b < barCount; b++) {
      const t0 = Math.pow(b / barCount, 1.35);
      const t1 = Math.pow((b + 1) / barCount, 1.35);
      const i0 = Math.max(1, Math.floor(t0 * maxBin));
      const i1 = Math.max(i0, Math.floor(t1 * maxBin));
      let acc = 0;
      for (let i = i0; i <= i1; i++) acc += this.freqData[i];
      const norm = Math.min(1, (acc / Math.max(1, i1 - i0 + 1)) / 210);
      this.smoothBars[b] += (norm - this.smoothBars[b]) * 0.45;
    }

    return {
      open: this.smoothOpen,
      form: this.smoothForm,
      funnel: this.smoothFunnel,
      pucker: this.smoothPucker,
      vowel,
      level: Math.min(1, rms * 5.8),
      bars: this.smoothBars,
    };
  }
}
