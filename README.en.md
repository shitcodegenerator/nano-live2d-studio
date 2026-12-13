<div align="center">

# NanoLive2D Studio

**Zero-Cubism AI Live2D Decomposition, WebGL2 Rigging, 52-ARKit Face Tracking & Cross-Platform Transparent Desktop Pet**

Turn any 2D illustration into a 38-layer, 60 FPS animated Live2D VTuber avatar using **Google Gemini Nano Banana 3**, a custom **WebGL2 Stencil & Cubic Bezier** engine, real-time **MediaPipe 52-ARKit** face tracking, and a borderless **Windows / macOS transparent floating desktop companion**.

[**Live Demo**](https://nano-live2d-studio.nano-live2d-studio.workers.dev) · [**简体中文**](./README.md) · [**English**](./README.en.md)

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Cloudflare%20Workers-f38020.svg)](https://nano-live2d-studio.nano-live2d-studio.workers.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-ea580c.svg)](./LICENSE)
[![WebGL2](https://img.shields.io/badge/Engine-WebGL2%2060FPS-10b981.svg)](#architecture)
[![Desktop Pet](https://img.shields.io/badge/Desktop%20Pet-Windows%20%26%20macOS-2563eb.svg)](#tutorial-1-transparent-desktop-pet-windows--macos)
[![Gemini API](https://img.shields.io/badge/AI-Gemini%20Nano%20Banana%203-f59e0b.svg)](#tutorial-3-creating-your-own-live2d-character-with-nano-banana-3)

**Live Demo URL**: https://nano-live2d-studio.nano-live2d-studio.workers.dev

<br />

<img src="./docs/images/studio-hero-light.png" alt="NanoLive2D Studio Light Theme" width="100%" />

</div>

---

## Live Demo (Try Instantly in Browser)

> [!TIP]
> **Open Online Demo**: [https://nano-live2d-studio.nano-live2d-studio.workers.dev](https://nano-live2d-studio.nano-live2d-studio.workers.dev) (hosted globally on Cloudflare Workers)
>
> - **Zero setup required**: Test the 60 FPS WebGL2 rig, 8 expressions & motions, **100% local in-browser 52-ARKit webcam face tracking** (no video leaves your device), microphone lip-sync, Hair Fit micro-adjuster, drag-pan canvas, and layered `.psd` / `.zip` import-export right away.
> - **AI 38-Layer Decomposition (BYOK)**: Click **API** in the top-right bar and paste your own Google Gemini API Key to generate and decompose custom characters directly online.
> - **Want the borderless transparent Desktop Pet?** Follow [Quick Start](#quick-start) below to run locally (`npm run dev` or `npm run desktop:standalone`), since native transparent Electron overlays require a local desktop process.

---

## Highlights

- **AI-Powered 38-Layer Live2D Decomposition (No Live2D Cubism Required)**
  - Uses official Google Gemini API (`gemini-nano-banana-3` + `gemini-4-hydrogen`) to split a single character illustration into cleanly inpainted RGBA layers: forehead-overpainted face base, skull-locked bangs, twin-tails, side locks, ahoge, independent sclera/iris/highlights, stationary lower eyelashes, curved closed eyes, mutually exclusive mouth states, torso, and shoulder-tucked independent arms.
  - Inspect layer quality with live **Exploded Layer View** and per-layer **Solo** mode; export as a **standard layered `.psd`** or portable **`.zip` live rig bundle**.
- **60 FPS Full-Stack WebGL2 Live2D Engine (All 16 Core Live2D Techniques)**
  - **Spherical 4×4 Warp Deformer & Bilinear 4-Corner Synthesis**: True facial depth differential + `ax × ay` diagonal corner synthesis, paired with an interactive **3×3 XY Corner Pad**, **diamond Keyform snap nodes**, live **Warp/Rotation Deformer visualization**, and **alpha-pruned ArtMesh**.
  - **Boundary Seam Glue + Dynamic Draw Order + Clipping Masks**: Welds chin-to-neck, hair-root-to-crown, and shoulder seams against cracking at extreme angles; auto-swaps far-side ears/side-hair behind the face on deep head turns; triple-pass WebGL2 Stencil clipping masks with custom per-layer mask rebinding & invert mask.
  - **Multi-Segment Pendulum Physics & Organic Idle**: 12 damped pendulum chains (hair, twin-tails, ahoge, eye-jelly, raglan arms, bust bounce) with 4 physics presets and 3 auto-blink cadences.
- **Local Real-Time 52-ARKit Face Tracking & 5-Vowel Audio Lip-Sync**
  - Runs 100% locally in-browser via **MediaPipe Face Landmarker** (52 ARKit blendshapes + head 3D pose + vertical float) with One-Euro low-latency filtering and privacy point-cloud mode.
  - Multi-band formant **5-vowel (A/I/U/E/O) lip-sync** from either live microphone or **uploaded local audio files (MP3/WAV)** with a real-time 12-bar spectrum meter and 9 mutually exclusive expressions (including anime Troubled / `困り顔`).
- **Single-Camera Cross-Process Sync (Web Studio + Desktop Pet + OBS)**
  - Start your webcam/microphone **once** in the web Studio and drive the web preview, the transparent **Windows / macOS Electron desktop pet**, and **OBS Browser Sources** simultaneously at real-time frame rate over a local SSE sync bus — avoiding Windows DirectShow single-process camera locks.
- **Cross-Platform Borderless Transparent Desktop Pet (Windows & macOS)**
  - True pixel-transparent frameless always-on-top avatar floating over slides, IDEs, browsers, or screen recordings (Screen Studio, OBS, QuickTime).
  - Drag anywhere to position, mouse wheel to resize, 30 Hz global OS cursor gaze, native System Tray / Menu Bar menu, and global click-through toggle (`Ctrl+Shift+L` on Windows / `Cmd+Shift+L` on macOS).
- **Hair Fit Micro-Adjuster, Smooth Drag-Panning & Bilingual UI (ZH / EN)**
  - Fine-tune any hair layer's X/Y alignment (down to 1 px nudges) and scale live without re-rendering assets; edits auto-save locally and sync to the desktop pet.
  - Hold left-click anywhere on the canvas to freely drag-pan at 60 FPS, scroll to zoom, click `%` to recenter, and toggle **中文 / EN** live from the top-right bar.
  - Manage custom creations/imports and **remove or restore default demo characters** anytime in the Character Library.

---

## Visual Showcase

<table>
  <tr>
    <td width="50%">
      <img src="./docs/images/studio-hero-dark.png" alt="Dark Obsidian Studio Theme" />
      <p align="center"><sub><b>Dark Obsidian Theme & Live 60 FPS Telemetry Bars</b></sub></p>
    </td>
    <td width="50%">
      <img src="./docs/images/hair-adjust-and-rig.png" alt="Hair Fit Micro-Adjuster" />
      <p align="center"><sub><b>Dedicated Hair Fit Micro-Adjuster (1px Nudge & Live Sync)</b></sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/images/expressions-showcase.jpg" alt="8 Facial Expressions" />
      <p align="center"><sub><b>8 Crisp Mutually Exclusive Expressions (Zero Double-Mouth Artifacts)</b></sub></p>
    </td>
    <td width="50%">
      <img src="./docs/images/arms-sway-showcase.jpg" alt="Shoulder-Pivoted Arm Sway" />
      <p align="center"><sub><b>Raglan Shoulder-Pivoted Dual-Arm Breathing & Tilt Sway</b></sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/images/desktop-pet-panel.png" alt="Transparent Desktop Pet Panel" />
      <p align="center"><sub><b>Windows / macOS Transparent Desktop Pet, PiP & OBS Overlay Controls</b></sub></p>
    </td>
    <td width="50%">
      <img src="./docs/images/character-library.png" alt="Character Library" />
      <p align="center"><sub><b>Character Library with Default Preset Delete & Restore</b></sub></p>
    </td>
  </tr>
</table>

---

## Architecture

```mermaid
flowchart LR
  A["2D Character Image"] --> B["Gemini Nano Banana 3<br/>+ Gemini 4 Vision Landmarks"]
  B --> C["Pixel-Fidelity Post-Processor<br/>(Matte, Lash Split, Arm Split)"]
  C --> D["WebGL2 Stencil & Bezier<br/>60 FPS Engine + Pendulum Physics"]
  E["Single Webcam (52-ARKit)<br/>+ Mic Audio Lip-Sync"] --> D
  D --> F["Web Studio UI<br/>(Live Telemetry + Hair Adjuster)"]
  D -->|"/api/sync/push -> SSE /api/sync/stream"| G["Windows / macOS Electron<br/>Transparent Desktop Pet"]
  D -->|"?overlay=1&bg=transparent"| H["OBS Studio Browser Source"]
```

---

## Quick Start

> **Want to try it without installing?** Open the live hosted demo directly: [https://nano-live2d-studio.nano-live2d-studio.workers.dev](https://nano-live2d-studio.nano-live2d-studio.workers.dev)

### Prerequisites

- **Node.js 20+** (recommended: Node.js 22 LTS)
- **npm 10+**
- Optional: A [Google AI Studio Gemini API Key](https://aistudio.google.com/apikey) if you want to generate or decompose brand-new characters (all viewing, face tracking, arm/hair physics, PSD/ZIP import-export, and desktop pet features work **100% free offline without an API key**).

### 1. Clone & Install

```bash
git clone https://github.com/Return7-T/nano-live2d-studio.git
cd nano-live2d-studio
npm install
```

### 2. Configure API Key (Optional)

You can configure your key either in the web UI (top-right **API** button, stored strictly in your browser `localStorage`) or via `.env`:

```bash
cp .env.example .env
# Edit .env and set GEMINI_API_KEY=your_key_here
```

### 3. Run Studio Locally (macOS / Windows / Linux)

```bash
npm run dev
```

Open **http://localhost:5173** in Chrome, Edge, or Safari.
- Frontend Studio runs on `http://localhost:5173`
- Local API & Cross-Process Mocap Sync Server runs on `http://localhost:3001`

### 4. Deploy Your Own Online Demo to Cloudflare Workers (Optional)

The repository ships with `wrangler.jsonc` and an edge worker at `worker/index.ts`, ready for one-command deployment:

```bash
npm run build
npx wrangler deploy
```

---

## Tutorials

### Tutorial 1: Transparent Desktop Pet (Windows & macOS)

Float your Live2D avatar directly over PowerPoint, VS Code, browsers, or screen recordings with **zero window borders and true alpha transparency**.

#### Option A: Launch directly from Web Studio (Recommended for Single-Cam Sync)
1. Start the studio with `npm run dev` and open `http://localhost:5173`.
2. (Optional) Click **面捕 (Mocap)** or **面捕舱** to enable your webcam/microphone in the web studio.
3. Click **主播浮窗** in the top-right bar → **一键启动透明桌宠**.
4. The borderless transparent window spawns on top of all apps and automatically syncs with your single web camera (`主站联动` / `单动捕联动中` badge turns green).

#### Desktop Pet Controls
| Action | Windows | macOS |
| :--- | :--- | :--- |
| Move avatar | Left-drag anywhere on avatar | Left-drag anywhere on avatar |
| Resize avatar | Mouse wheel scroll on avatar | Trackpad / mouse wheel scroll |
| One-click swap side (Left ⇄ Right) | Click **Side** or `Ctrl + Shift + S` | Click **Side** or `Cmd + Shift + S` |
| Toggle click-through lock | `Ctrl + Shift + L` (or System Tray) | `Cmd + Shift + L` (or Menu Bar Tray) |
| Hover micro-toolbar | Hover mouse over avatar | Hover mouse over avatar |
| Right-click system tray | Taskbar notification tray icon | Top menu bar orange badge |

#### Option B: Run Standalone Desktop Pet (Offline)
```bash
npm run desktop:standalone
```
If the web studio is running, the desktop pet auto-connects for single-cam sync; otherwise it boots an embedded local static server automatically.

#### Option C: Package Standalone Windows `.exe` or macOS `.dmg`
- **On Windows** (builds Portable `.exe` + NSIS installer into `release/`):
  ```bash
  npm run build:desktop:win
  ```
- **On macOS** (builds `.dmg` into `release/`):
  ```bash
  npm run build:desktop:mac
  ```
- **Automated GitHub Releases**: Copy [`docs/release-desktop.yml.example`](./docs/release-desktop.yml.example) to `.github/workflows/release-desktop.yml`, then push a version tag (`git tag v1.0.0 && git push origin v1.0.0`) to automatically build and publish both Windows `.exe` and macOS `.dmg` on GitHub Actions.

---

### Tutorial 2: OBS Studio Transparent Overlay

1. Start Studio (`npm run dev`), turn on **面捕 (Webcam)** or **麦克风音捕 (Mic)** if desired.
2. Click **主播浮窗** → **复制 OBS 透明源** (`http://localhost:5173/?overlay=1&bg=transparent`).
3. In OBS Studio, add a **Browser Source**, paste the URL, set Width `864` × Height `1152`, and leave custom CSS empty — the background is natively alpha-transparent and mirrors your Studio mocap live.

---

### Tutorial 3: Creating Your Own Live2D Character with Nano Banana 3

1. Click **API** (top-right) and enter your official Google Gemini API Key.
2. Click **+ 拆件** (top-left).
3. Either:
   - **Upload an existing front-facing symmetrical character illustration** (white or solid background works best), or
   - **Generate a character from a text prompt** directly inside the modal.
4. Choose **Precision Mode (2K / 1K)** and start decomposition. The server streams each layer live via SSE, performs original-pixel fidelity alignment, splits lower eyelashes, and auto-rigs all landmarks.
5. Once loaded, export your work anytime via **导入导出** → **导出分层 PSD** or **导出运行包 (.zip)**.

---

### Tutorial 4: Fine-Tuning Hair Alignment (Hair Fit Adjuster)

AI-generated or custom-imported PSD hair layers can occasionally sit 2–5 px off the crown seam:
1. Click **头发微调** on the bottom command dock.
2. Select any hair layer chip (`画左双马尾`, `画右双马尾`, `前刘海`, `画左鬓发`, `画右鬓发`, `头顶呆毛`, etc.).
3. Use the **1 px arrow buttons** (`← ↑ ↓ →`) or the **X / Y / Scale** sliders to snap the layer flush against the head.
4. Changes persist automatically in `localStorage` and broadcast live to the transparent Desktop Pet.

---

### Tutorial 5: Removing or Replacing Default Demo Characters

Before showcasing your own IP or distributing a customized studio:
1. Click **角色库** (top-left).
2. Click the **Trash** icon on any built-in demo character to remove it from both the quick-switcher bar and the library (or delete any custom project permanently).
3. If you ever want the demo characters back, click **恢复已移除** inside the Character Library.
4. To remove default preset files permanently from disk in your fork, delete `public/presets/re7-pro` and `public/presets/re7-girl` (or replace them with your own `rig.json` + `parts/`).

---

## Project Structure

```text
nano-live2d-studio/
├── desktop/                     # Cross-platform Electron transparent desktop pet
│   ├── main.cjs                 # Window transparency, Tray menu, global cursor, offline server
│   └── preload.cjs              # Secure IPC bridge & platform hotkey metadata
├── docs/images/                 # Showcase screenshots for documentation
├── public/presets/              # Optional built-in demo characters (re7-pro, re7-girl)
├── server/
│   ├── index.ts                 # Express API, SSE decomposition, cross-process mocap sync hub
│   └── nanoBanana.ts            # Official Google Gemini v1beta (NB3 + Gemini 4) pipeline
├── src/
│   ├── components/
│   │   ├── Live2DStage.tsx      # 60 FPS WebGL2 loop, organic idle/breathing, PiP & desktop drag
│   │   ├── RightInspector.tsx   # Zero-re-render 60 FPS live telemetry bars, layers, physics
│   │   ├── HairAdjustPopover.tsx# Per-hair-layer X/Y/scale micro-adjuster
│   │   ├── MocapPod.tsx         # Collapsible webcam + 468-landmark point-cloud pod
│   │   ├── HistoryDrawer.tsx    # Character library with built-in delete/restore
│   │   ├── CreatorModal.tsx     # AI character generation & decomposition wizard
│   │   └── ApiSettingsModal.tsx # BYOK Gemini API settings
│   ├── engine/
│   │   ├── webgl2Renderer.ts    # WebGL2 Stencil/Bezier deformation, arm/hair/eye/mouth rig
│   │   ├── physics.ts           # Multi-segment PendulumChain (hair, arms, eye-jelly, bounce)
│   │   ├── partPostProcessor.ts # Pixel-fidelity matte, lash & mouth micro-splitting
│   │   └── presets.ts           # 8 expressions & 5 procedural motions
│   ├── mocap/
│   │   ├── faceTracker.ts       # MediaPipe 52-ARKit + One-Euro filter + vertical noseY float
│   │   └── audioLipSync.ts      # Web Audio RMS/formant real-time lip-sync
│   └── utils/rigArchive.ts      # Layered PSD & ZIP import/export (ag-psd + JSZip)
├── worker/
│   └── index.ts                 # Cloudflare Workers edge router & BYOK Gemini API proxy
├── wrangler.jsonc               # Cloudflare Workers static assets + worker config
└── docs/release-desktop.yml.example # GitHub Actions template for Windows .exe & macOS .dmg builds
```

---

## FAQ

**Q: Do I need a Gemini API key just to try the studio, face tracking, or desktop pet?**
No. Viewing presets, importing your own `.psd`/`.zip` characters, 52-ARKit webcam tracking, microphone lip-sync, and the Windows/macOS transparent desktop pet all run 100% locally without any API key.

**Q: Why does single-camera sync matter on Windows?**
Windows DirectShow locks a webcam to one process at a time. Because NanoLive2D Studio runs MediaPipe once inside your browser tab and relays lightweight pose parameters at ~45–60 Hz over a local SSE channel (`/api/sync/stream`) to the Electron desktop pet and OBS Browser Source, you never hit camera conflicts and save ~50% CPU/GPU.

**Q: My transparent desktop pet is locked in click-through mode — how do I move it again?**
Press `Ctrl + Shift + L` on Windows/Linux or `Cmd + Shift + L` on macOS, or right-click the orange **NanoLive2D** icon in your System Tray / Menu Bar and choose **Unlock Mouse Drag**.

---

## License

Released under the [MIT License](./LICENSE).
