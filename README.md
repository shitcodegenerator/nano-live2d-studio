<div align="center">

# NanoLive2D Studio

**无需 Live2D Cubism 的 AI 分层拆件、WebGL2 骨骼绑定、52-ARKit 本地实时面捕与跨平台透明桌宠工作台**

只需一张二次元立绘，借助 **Google Gemini Nano Banana 3** 自动拆解为 38 层无穿帮 RGBA 部件，在浏览器中通过自研 **WebGL2 Stencil + 4×4 贝塞尔网格** 引擎 60 FPS 实时驱动，支持 **MediaPipe 52-ARKit** 本地摄像头面捕、麦克风口型同步，以及 **Windows / macOS 无边框真透明悬浮桌宠**。

[**在线体验 Live Demo**](https://nano-live2d-studio.nano-live2d-studio.workers.dev) · [**简体中文**](./README.md) · [**English**](./README.en.md)

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Cloudflare%20Workers-f38020.svg)](https://nano-live2d-studio.nano-live2d-studio.workers.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-ea580c.svg)](./LICENSE)
[![WebGL2](https://img.shields.io/badge/引擎-WebGL2%2060FPS-10b981.svg)](#技术架构)
[![Desktop Pet](https://img.shields.io/badge/透明桌宠-Windows%20%26%20macOS-2563eb.svg)](#教程一windows--macos-真透明无边框桌宠)
[![Gemini API](https://img.shields.io/badge/AI-Gemini%20Nano%20Banana%203-f59e0b.svg)](#教程三用-nano-banana-3-生成并拆解自己的角色)

**在线演示地址**：https://nano-live2d-studio.nano-live2d-studio.workers.dev

<br />

<img src="./docs/images/studio-hero-light.png" alt="NanoLive2D Studio 浅色画廊主题" width="100%" />

</div>

---

## 在线演示（免安装直接体验）

> [!TIP]
> **立即访问在线版**：[https://nano-live2d-studio.nano-live2d-studio.workers.dev](https://nano-live2d-studio.nano-live2d-studio.workers.dev)（部署于 Cloudflare Workers 全球边缘节点）
>
> - **零安装即开即玩**：直接体验 60 FPS WebGL2 渲染、8 套表情与动作、**本地浏览器 52-ARKit 摄像头面捕**（视频流仅在本地计算，不上传服务器）、麦克风口型同步、头发贴合微调、画布自由拖拽缩放与分层 `.psd` / `.zip` 导入导出。
> - **AI 在线拆件（BYOK）**：点击网页右上角 **API** 填入自己的 Google Gemini API Key，即可在浏览器中直接体验 Nano Banana 3 自动生成与 38 层拆件。
> - **需要真透明无边框桌面宠物？** 请按下方 [快速开始](#快速开始) 在本地运行 `npm run dev` 或 `npm run desktop:standalone`（Electron 原生透明窗口需本地运行）。

---

## 核心特性

- **AI 自动 38 层 Live2D 高精拆件（零手工拆分）**
  - 接入官方 Google Gemini API（`gemini-nano-banana-3` + `gemini-4-hydrogen`），自动补全被遮挡区域（完整额头/颈根/肩袖）并拆分前刘海、左右双马尾、鬓发、呆毛、独立眼白/虹膜/双高光、静止下睫毛、闭合眼弧、互斥口型、躯干与独立双臂。
  - 支持**爆炸分层视图（Exploded View）**与**单层独显（Solo）**检查遮挡补全质量，一键导出 **标准分层 `.psd`** 或 **`.zip` 实时运行包**。
- **60 FPS WebGL2 商业级 Live2D 引擎（对标 16 项专业能力）**
  - **球面 4×4 曲面变形器 + 四角形变自动合成**：五官纵深差分位移配合 `ax × ay` 双线性四角耦合，右侧内置 **3×3 九宫格 XY 视角盘**、**菱形 Keyform 吸附点**，以及可一键叠加的 **曲面网格 / 旋转骨轴变形器可视化** 与 **贴边裁剪艺术网格（ArtMesh）**。
  - **胶水接缝缝合（Glue）+ 动态描画顺（Dynamic Draw Order）+ 裁剪蒙版**：自动焊接下巴-颈部、发根-头冠、肩关节边界防大角度裂口；大角度转头自动切换远侧耳/鬓发绘制层级；三通道 WebGL2 Stencil 裁剪蒙版（支持图层内自定义绑定与反选）。
  - **多段阻尼摆锤物理与自然待机**：前发、双马尾、侧发、呆毛、瞳孔高光果冻感与插肩袖双臂惯性解算，内置 4 档物理手感预设与 3 档自然眨眼频率。
- **100% 本地实时 52-ARKit 面捕与 5 元音音频口型同步**
  - 浏览器本地运行 **MediaPipe Face Landmarker**（52 个 ARKit 混合变形权重 + 头部 3D 姿态 + 鼻尖高度上下跟随），内置 One-Euro 低延迟滤波与隐私点云模式，视频流不上传任何服务器。
  - 支持麦克风与**本地音频文件（MP3/WAV）**实时 5 元音（A/I/U/E/O）共振峰口型同步与 12 频段声波可视化，内置 9 套互斥表情（含经典「委屈 / 困り顔」）。
- **单摄像头跨进程实时联动（主网页 + 透明桌宠 + OBS）**
  - 只需在主网页控制台开启**一次**摄像头面捕或麦克风音捕，本地 SSE 高速同步总线就会以实时帧率同时驱动网页预览、**Windows / macOS Electron 透明桌宠** 以及 **OBS 透明浏览器源**。
  - 彻底规避 Windows DirectShow 摄像头无法被多进程同时占用的问题，同时大幅降低 GPU/CPU 开销。
- **Windows / macOS 跨平台无边框真透明桌宠**
  - 100% Alpha 透明镂空置顶悬浮在 PPT、IDE、浏览器与录屏软件（Screen Studio / OBS / QuickTime）之上。
  - 支持鼠标拖拽摆位、滚轮缩放、30 Hz 全局屏幕光标视线跟随、系统托盘 / 菜单栏右键菜单，以及全局鼠标穿透快捷键（Windows `Ctrl+Shift+L` / macOS `⌘⇧L`）。
- **头发贴合微调、自由拖动画布与完整中英双语界面**
  - 底部命令栏直达 **「头发微调」** 面板，支持对任意头发图层进行 **1 px 十字微移**、X/Y 偏移与局部缩放，自动持久化保存并实时同步至桌宠。
  - 画布支持**左键按住 1:1 丝滑拖动平移** + 滚轮缩放 + 一键居中复位，右上角支持 **中 / EN 双语界面一键切换**。
  - 角色库支持管理自定义工程，并支持**一键移除/隐藏默认示例角色**（也可随时一键恢复）。

---

## 实机效果一览

<table>
  <tr>
    <td width="50%">
      <img src="./docs/images/studio-hero-dark.png" alt="暗夜主题与 60 FPS 实时遥测参数条" />
      <p align="center"><sub><b>暗夜工作台主题与 60 FPS 实时联动参数条</b></sub></p>
    </td>
    <td width="50%">
      <img src="./docs/images/hair-adjust-and-rig.png" alt="头发贴合微调面板" />
      <p align="center"><sub><b>独立「头发贴合微调」面板（1px 微移 + 实时同步桌宠）</b></sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/images/expressions-showcase.jpg" alt="8 种表情实机效果" />
      <p align="center"><sub><b>8 套单层互斥表情（零双层嘴 / 零眼白穿帮）</b></sub></p>
    </td>
    <td width="50%">
      <img src="./docs/images/arms-sway-showcase.jpg" alt="双臂呼吸摆动效果" />
      <p align="center"><sub><b>插肩袖独立双臂呼吸摆动与歪头惯性联动</b></sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/images/desktop-pet-panel.png" alt="主播浮窗与桌宠控制" />
      <p align="center"><sub><b>Windows / macOS 真透明桌宠、网页 PiP 与 OBS 透明源面板</b></sub></p>
    </td>
    <td width="50%">
      <img src="./docs/images/character-library.png" alt="角色库管理" />
      <p align="center"><sub><b>角色库支持删除/隐藏默认示例角色与随时一键恢复</b></sub></p>
    </td>
  </tr>
</table>

---

## 技术架构

```mermaid
flowchart LR
  A["2D 角色立绘"] --> B["Gemini Nano Banana 3 分层<br/>+ Gemini 4 视觉关键点识别"]
  B --> C["像素级后处理流水线<br/>(透明扣底 / 上下睫毛剥离 / 独立拆臂)"]
  C --> D["WebGL2 Stencil + 4x4 贝塞尔<br/>60 FPS 渲染 + 多段摆锤物理"]
  E["单路摄像头 (52-ARKit)<br/>+ 麦克风实时音捕"] --> D
  D --> F["Web 主控制台<br/>(实时参数条 + 头发微调)"]
  D -->|"/api/sync/push -> SSE /api/sync/stream"| G["Windows / macOS Electron<br/>无边框真透明桌宠"]
  D -->|"?overlay=1&bg=transparent"| H["OBS Studio 透明浏览器源"]
```

---

## 快速开始

> **只想先试试效果？** 无需安装环境，直接打开在线演示地址：[https://nano-live2d-studio.nano-live2d-studio.workers.dev](https://nano-live2d-studio.nano-live2d-studio.workers.dev)

### 环境准备

- **Node.js 20+**（推荐 Node.js 22 LTS）
- **npm 10+**
- （可选）[Google AI Studio Gemini API Key](https://aistudio.google.com/apikey) —— 仅在需要**新建/拆解自定义角色**时才需要填写；直接体验内置角色、导入本地 `.psd`/`.zip`、52-ARKit 摄像头面捕、麦克风口型同步及透明桌宠均 **无需任何 API Key，100% 免费本地运行**。

### 1. 克隆并安装依赖

```bash
git clone https://github.com/Return7-T/nano-live2d-studio.git
cd nano-live2d-studio
npm install
```

### 2. 配置 API Key（可选）

你可以直接在网页右上角点击 **API** 弹窗填写（BYOK 模式，仅保存在浏览器本地），或者复制 `.env.example`：

```bash
cp .env.example .env
# 打开 .env 填入 GEMINI_API_KEY=你的密钥
```

### 3. 一键启动（Windows / macOS / Linux 通用）

```bash
npm run dev
```

浏览器打开 **http://localhost:5173** 即可使用：
- Web 控制台：`http://localhost:5173`
- 本地后端与跨进程动捕同步服务：`http://localhost:3001`

### 4. 一键部署自己的在线版（Cloudflare Workers，可选）

本项目已内置 `wrangler.jsonc` 与边缘入口 `worker/index.ts`，可直接免费部署到你自己的 Cloudflare Workers 域名：

```bash
npm run build
npx wrangler deploy
```

---

## 详细使用教程

### 教程一：Windows / macOS 真透明无边框桌宠（单摄像头联动）

录屏讲解、直播或日常写代码时，可以让 Live2D 角色 100% 透明抠图悬浮在屏幕最前方，并且与主网页**共享同一路摄像头面捕与麦克风口型**。

#### 方式 A：从主网页一键启动（推荐，自动单面捕联动）
1. 运行 `npm run dev` 并打开 `http://localhost:5173`。
2. 在底栏点击 **面捕** 或 **面捕舱** 开启摄像头面捕 / 麦克风音捕。
3. 点击右上角 **主播浮窗** → **一键启动透明桌宠**。
4. 桌宠窗口会直接悬浮于所有应用上方；此时主网页底栏会亮起绿色 **「单动捕联动中」**，桌宠悬停栏也会亮起 **「主站联动」** —— 你只需要开一次摄像头，网页和桌宠会同步实时动起来！

#### 桌宠交互快捷键与操作
| 操作 | Windows | macOS |
| :--- | :--- | :--- |
| 移动桌宠位置 | 鼠标左键按住人物直接拖拽 | 鼠标左键按住人物直接拖拽 |
| 调整桌宠大小 | 鼠标指向人物直接滚轮缩放 | 鼠标指向人物滚轮 / 触控板缩放 |
| 一键换边（左 ⇄ 右，避开右下角按钮） | 点底部 **换边** 或 `Ctrl + Shift + S` | 点底部 **换边** 或 `⌘ + Shift + S` |
| 锁定 / 解锁鼠标穿透 | `Ctrl + Shift + L`（或托盘菜单） | `⌘ + Shift + L`（或菜单栏图标） |
| 唤出悬停快捷条 | 鼠标移入人物底部自动显示，移出自动隐藏 | 鼠标移入人物底部自动显示，移出自动隐藏 |
| 系统托盘控制 | 任务栏右下角橙色圆点右键菜单 | 顶部菜单栏橙色圆点点击菜单 |

#### 方式 B：离线独立启动桌宠
```bash
npm run desktop:standalone
```
如果此时主网页正在运行，桌宠会自动接入同步；如果未启动主网页，桌宠会自动启动内置静态服务离线运行，仍支持全局光标跟随、呼吸摆动与独立麦克风/面捕。

#### 方式 C：打包成 Windows `.exe` 或 macOS `.dmg` 独立程序
- **在 Windows 上打包便携版 `.exe` 与安装包**（输出到 `release/`）：
  ```bash
  npm run build:desktop:win
  ```
- **在 macOS 上打包 `.dmg`**（输出到 `release/`）：
  ```bash
  npm run build:desktop:mac
  ```
- **GitHub Actions 自动双端打包**：将仓库内置模板 [`docs/release-desktop.yml.example`](./docs/release-desktop.yml.example) 复制到 `.github/workflows/release-desktop.yml`，之后推送版本标签（如 `git tag v1.0.0 && git push origin v1.0.0`）即可在云端自动编译并发布 Windows `.exe` 与 macOS `.dmg`。

---

### 教程二：接入 OBS Studio 原生透明源

1. 启动主控制台（`npm run dev`），按需开启面捕或麦克风音捕。
2. 点击右上角 **主播浮窗** → **复制 OBS 透明源**（链接形如 `http://localhost:5173/?overlay=1&bg=transparent`）。
3. 在 OBS 中新建 **浏览器源（Browser Source）**，粘贴链接，宽高设为 `864 × 1152`，无需加绿幕滤镜即可获得边缘干净的原生透明通道，并实时同步主控制台的动捕与表情。

---

### 教程三：用 Nano Banana 3 生成并拆解自己的角色

1. 点击右上角 **API**，填入官方 Google Gemini API Key。
2. 点击左上角橙色 **+ 拆件** 按钮。
3. 上传一张**正面、左右对称、纯色底**的角色立绘（或直接输入提示词生成新立绘）。
4. 选择 **高精度面部模式（推荐 2K / 1K）** 开始拆件。系统会逐层流式输出，自动执行原画级像素还原、分离静止下睫毛与互斥口型，并完成全部关键点绑定。
5. 完成后可通过右上角 **导入导出** 导出 **分层 `.psd`** 或 **`.zip` 运行包** 留档分享。

---

### 教程四：用「头发微调」消除 AI 拆件的细微接缝

遇到部分自定义角色的双马尾、刘海或呆毛存在几像素偏位时，无需重新生成：
1. 点击底部命令栏的 **头发微调** 按钮。
2. 选中对应头发图层（`画左双马尾`、`画右双马尾`、`前刘海`、`画左鬓发`、`画右鬓发`、`头顶呆毛` 等）。
3. 使用 **1 px 方向微调键（← ↑ ↓ →）** 或 **水平 / 垂直 / 缩放** 滑块微调至严丝合缝。
4. 调整结果自动保存在本地浏览器，并实时同步到正在运行的透明桌宠。

---

### 教程五：删除/隐藏默认示例角色与定制自己的开源版本

1. 点击左上角 **角色库**。
2. 点击任意内置示例角色右侧的 **删除图标**，即可将其从顶栏和角色库中移除（自定义角色则直接永久删除）。
3. 如需还原默认角色，在角色库顶部点击 **恢复已移除** 即可一键找回。
4. 如果你打算 Fork 本项目并彻底替换成自己的 IP 角色，可直接删除或替换 `public/presets/re7-pro` 与 `public/presets/re7-girl` 目录下的模型文件。

---

## 目录结构

```text
nano-live2d-studio/
├── desktop/                     # Windows / macOS 跨平台 Electron 透明桌宠
│   ├── main.cjs                 # 透明置顶窗口、系统托盘、全局光标、离线静态服务
│   └── preload.cjs              # 安全 IPC 桥接与跨平台快捷键信息
├── docs/images/                 # README 展示截图
├── public/presets/              # 可选内置示例模型（re7-pro、re7-girl）
├── server/
│   ├── index.ts                 # Express API、SSE 流式拆件、跨进程单动捕同步总线
│   └── nanoBanana.ts            # 官方 Google Gemini v1beta (NB3 + Gemini 4) 拆件管线
├── src/
│   ├── components/
│   │   ├── Live2DStage.tsx      # WebGL2 60FPS 渲染循环、自然呼吸待机、PiP 与桌宠拖拽
│   │   ├── RightInspector.tsx   # 零 React 重渲染的 60FPS 实时参数条、图层与物理开关
│   │   ├── HairAdjustPopover.tsx# 头发贴合微调浮窗（X/Y 1px 微移与局部缩放）
│   │   ├── MocapPod.tsx         # 可折叠摄像头面捕 + 468 关键点隐私点云舱
│   │   ├── HistoryDrawer.tsx    # 角色库（内置角色隐藏/恢复 + 自定义角色管理）
│   │   ├── CreatorModal.tsx     # AI 角色生成与拆件向导
│   │   └── ApiSettingsModal.tsx # BYOK Gemini API 配置弹窗
│   ├── engine/
│   │   ├── webgl2Renderer.ts    # WebGL2 Stencil/贝塞尔网格形变、双臂/发冠/眼口绑定
│   │   ├── physics.ts           # 多段阻尼摆锤物理（头发、双臂、瞳孔果冻、弹跳）
│   │   ├── partPostProcessor.ts # 原画保真迁移、睫毛与口型精细拆层
│   │   └── presets.ts           # 8 套表情预设与 5 套程序化互动动作
│   ├── mocap/
│   │   ├── faceTracker.ts       # MediaPipe 52-ARKit + One-Euro 滤波 + 鼻尖高度 Y 跟随
│   │   └── audioLipSync.ts      # Web Audio 实时声学口型同步
│   └── utils/rigArchive.ts      # 分层 PSD / ZIP 导入导出（ag-psd + JSZip）
├── worker/
│   └── index.ts                 # Cloudflare Workers 边缘入口与 BYOK Gemini API 路由
├── wrangler.jsonc               # Cloudflare Workers 静态资源 + 边缘函数部署配置
└── docs/release-desktop.yml.example # GitHub Actions 双端打包模板（Windows .exe 与 macOS .dmg）
```

---

## 常见问题

**Q：没有 Gemini API Key 也能运行吗？**
可以。预览内置角色、导入自己的 `.psd` / `.zip` 模型、摄像头 52-ARKit 实时面捕、麦克风口型同步、以及 Windows / macOS 透明桌宠全部在本地运行，无需配置任何 Key。

**Q：同时打开主网页和透明桌宠，摄像头会冲突吗？**
不会。在主网页开启一次面捕或音捕后，动作数据会通过本地 SSE 同步通道实时推送给桌宠和 OBS 透明源，桌宠端无需再次打开摄像头（Windows 下也能完美双端同步）。

**Q：开启鼠标穿透后，点不到桌宠怎么解锁？**
直接按全局快捷键解锁：Windows / Linux 按 `Ctrl + Shift + L`，macOS 按 `⌘ + Shift + L`；也可以右键点击任务栏托盘 / 顶部菜单栏中的橙色图标选择「解锁鼠标拖动」。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
