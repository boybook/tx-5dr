# TX-5DR

**现代化的业余无线电数字电台。** 随时随地通过浏览器操作 FT8、FT4 和语音模式。

[English](./README.md)

---

## 为什么选择 TX-5DR？

### 精美设计，化繁为简

TX-5DR 拥有精心打磨的现代化界面 —— 实时 WebGL 频谱瀑布图、直觉化的操作控件、桌面和移动端自适应布局。从一键自动 CQ 到拖拽调频，每一处交互都力求自然流畅。多操作员并行发射、OpenWebRX SDR 集成、远程语音通联等专业级能力，被无缝整合在简洁的界面之下，让你无需学习成本即可上手。

### 随时随地访问 —— 无需安装客户端

TX-5DR 采用现代前后端分离架构。服务端启动后（桌面、Linux 服务器或 Docker），通过**任意浏览器**即可操作电台 —— 笔记本、平板、手机，局域网或互联网均可。客户端零安装。

即便是**桌面应用（Electron）也内置了完整的服务端**，应用运行时随时可以通过浏览器远程连接。

### 共享电台 —— 多人同时操作

完整的角色权限系统（管理员 / 操作员 / 观察者），支持电台共享。多个操作员可以**同时使用同一部电台** —— 各自独立的呼号、频率和自动化配置，并行发射 FT8，系统自动完成音频混音。

### OpenWebRX 集成 —— 双全工与双周期发射

TX-5DR 可以连接 [OpenWebRX](https://www.openwebrx.de/) SDR 接收机作为辅助接收源。将远端 SDR 的音频接入本地解码管线后，你将获得：

- **双全工操作** —— 本地电台发射的同时，SDR 持续接收，消除收发切换间隙
- **双周期发射** —— 奇偶时隙均可实时解码，每个时隙都能发射，不再需要交替等待
- **优质接收性能** —— 充分利用远端高品质、低底噪的 SDR 接收站（如 KiwiSDR、WebSDR）进行解码，本地电台仅负责发射

一部半双工电台，即可实现等效全双工的 FT8/FT4 操作。

### 核心功能

- **数字模式**：FT8（15秒）、FT4（7.5秒）、语音（SSB/FM/AM），支持 Fox/Hound DXpedition 模式
- **CW 收发**：支持原生 CW 和基于 USB/LSB 的音频 CW，提供 DeepCW 智能解码、最多 10 路并行接收、自动寻台及独立文本显示
- **实时频谱**：GPU 加速 WebGL 瀑布图，支持缩放和平移
- **电台控制**：Hamlib（网络/串口）、ICOM WLAN（IC-705 WiFi 直连）、无电台监听模式
- **OpenWebRX SDR 接收**：连接远端 OpenWebRX 接收机，实现双全工解码与双周期发射
- **多操作员**：每人独立呼号、网格、频率和发射策略 —— 自动 CQ、自动应答、并行编码与音频混音
- **远程语音通联**：通过浏览器远程进行语音通联（SSB/FM）—— 麦克风音频实时传输到服务端并通过电台发射（需要 HTTPS）
- **通联日志与同步**：内置 ADIF 日志本，与 WaveLog、QRZ.com、LoTW 双向同步
- **PSKReporter**：自动将解码信号上报至全球 PSKReporter 网络
- **音频监控**：通过 WebRTC DataChannel 低延迟监听，并自动回退到 WebSocket
- **多语言**：完整的中文和英文界面

---

## 使用 SSB 收发 CW

类似 FLdigi 的音频 CW 工作方式，电台不需要具备原生 CW 模式。TX-5DR 直接处理电台的 SSB 接收音频，发射时生成经过包络整形的摩尔斯音频。

### 接收设置

1. 配置电台的接收音频输入，确认频谱瀑布图能够显示实际接收信号。
2. 进入 CW 页面，选择 USB 或 LSB，确保电台使用对应的边带。
3. 启用 CW 解码，选择接收路数及寻台方式。
4. 根据频谱上的标记查看各路解码文本。

| 接收方式 | 路数 | 适用场景 |
| --- | --- | --- |
| 原生 CW | 1 | 使用支持 CW 模式的电台 |
| SSB 单路 | 1 | 手动选择目标音频频率，专注接收一个电台 |
| SSB 固定多路 | 2～10 | 独立设置每路音频中心频率，并行监听 |
| SSB 自动寻台 | 2～10 | 自动寻找通带内的信号并分配空闲接收通道 |

选择「固定频点」后，每路默认中心频率依次为 150、450、750、1050、1350、1650、1950、2250、2550、2850 Hz。未自定义频点时，选择 N 路会使用前 N 个中心，不会重新均分整个通带。

在频谱上拖动对应通道的滤波框，可以单独对准目标信号，无需改变电台拨盘频率。软件会保存各路频点。调频后，该通道已确认的文字仍保留在转写记录中，其他通道继续接收。

例如，瀑布图上有两条信号分别位于 700 Hz 和 1200 Hz，可将接收路数设为 2，选择「固定频点」，再分别将两个滤波框拖到对应信号上。

自动寻台模式会根据实际信号分配通道，允许摩尔斯点划之间出现短暂静音。信号消失约 3 秒后释放通道。新信号锁定时会补送最多 600 毫秒的历史音频，减少首字符被截断的情况。

> 建议首次使用时选择 2 路自动寻台，滤波宽度从 200 Hz 开始调整。多路接收的滤波宽度上限为 300 Hz。实际可用范围取决于电台的 SSB 通带，部分电台会衰减低于 300 Hz 或高于 2700 Hz 的音频。
>
> 可直接选择 1–10 路接收，无需额外确认。路数越多，CPU 和内存占用通常越高。如果文字显示明显滞后，请先减少接收路数。

多路接收时，通道列表单独显示音频频率，文字预览和转写正文不添加频率前缀。调频后，新的报文在转写记录中另起一行。

### 音频频率与实际射频频率

SSB 模式下，频谱上的音频频率并不是电台的实际射频频率。

| 边带 | 实际射频频率 |
| --- | --- |
| USB | 电台显示频率 + 音频频率 |
| LSB | 电台显示频率 − 音频频率 |

例如，电台显示频率为 18.072 MHz，目标音频频率为 1535 Hz：

- USB：实际射频频率为 18.073535 MHz。
- LSB：实际射频频率为 18.070465 MHz。

### 发射设置

使用 SSB 音频 CW 发射时，需要正确配置电台的发射音频输入和 PTT 控制。发送前确认边带、发射音频频率和实际射频频率。

多路接收与发射频率相互独立，自动寻台不会自动改变发射频率，也不会触发发射。建议关闭语音压缩、混响等音频处理，使用假负载和低功率检查音频电平及发射频谱，避免过驱动。

仍可使用支持原生 CW 的电台及其原有键控方式。

技术细节参见 [DeepCW 解码引擎集成说明](./docs/decisions/deepcw-engine-integration.md)。

## 部署方式

| 方式 | 适用场景 | 说明 |
|------|---------|------|
| **桌面应用**（Electron） | Windows / macOS / Linux 图形界面 | 从 [GitHub Releases](https://github.com/boybook/tx-5dr/releases/tag/nightly-app) 下载 |
| **Linux 服务器**（deb/rpm） | 无头服务器、低成本硬件 | `tx5dr start` — 见 [服务器安装](#linux-服务器) |
| **Docker** | 容器化部署、快速体验 | `docker-compose up -d` — 见 [Docker](#docker) |

---

## 桌面应用

从 [GitHub Releases](https://github.com/boybook/tx-5dr/releases/tag/nightly-app) 下载对应平台的安装包。发布流程也会同步生成 OSS 国内镜像：

- **Windows**：`.msi` 安装包 或 `.7z` 便携版
- **macOS**：`.dmg`（Apple Silicon 和 Intel）
- **Linux**：`.deb` / `.rpm`（含 Electron 图形界面）

---

## Linux 服务器

纯服务器部署 —— 无需桌面环境，通过浏览器访问。

### 一键安装

Release 页面：
- GitHub：<https://github.com/boybook/tx-5dr/releases/tag/nightly-server>

下面这一键在线安装脚本和 `tx5dr update` 会在检测到中国大陆网络时优先使用 OSS 国内分发源，其他地区默认走 GitHub；如果 OSS 不可用，再自动回退到 GitHub。

```bash
# 自动检测架构、解析最新包元数据、修复所有依赖
curl -fsSL https://github.com/boybook/tx-5dr/releases/download/nightly-server/install-online.sh | sudo bash
```

或手动安装：
```bash
# 先从 GitHub Releases 或 OSS 国内镜像下载 TX-5DR-nightly-server-linux-amd64.deb
sudo dpkg -i --force-depends ./TX-5DR-nightly-server-linux-amd64.deb
sudo bash /usr/share/tx5dr/install.sh
```

### 常用命令

| 命令 | 说明 |
|------|------|
| `tx5dr start` | 启动服务，显示带认证令牌的 Web UI 地址 |
| `tx5dr stop` | 停止服务 |
| `tx5dr restart` | 重启服务 |
| `tx5dr status` | 状态面板（服务器、nginx、端口、SSL） |
| `tx5dr token` | 显示管理员令牌和登录 URL |
| `tx5dr update` | 下载并安装最新 nightly 版本 |
| `tx5dr cuda <install\|remove\|status>` | 管理 Linux x64 上可选的 DeepCW CUDA 组件（需要 NVIDIA 驱动和 CUDA 13） |
| `tx5dr doctor` | 全面环境诊断 |
| `tx5dr logs` | 跟踪服务日志（`--nginx` 查看 nginx 日志） |
| `tx5dr doctor --fix` | 运行诊断并自动修复安全的环境配置 |

### 公网域名升级后无法进入

新版本会校验浏览器的 Web Origin。使用反向代理、FRP 或端口映射从公网域名访问时，必须把完整 Origin（`http://` 或 `https://`、域名以及非默认端口）加入允许列表。被拒绝的页面会显示当前 Origin 和恢复步骤；也可以直接通过 SSH 修改配置：

```bash
sudo tx5dr stop
sudoedit /var/lib/tx5dr/config/auth.json
```

在现有 `remoteAccess` 对象中只修改以下两个字段，其他连接数和超时字段保持原样：

```json
"preset": "public",
"allowedOrigins": ["http://radio.example.com:8076"]
```

Origin 必须与浏览器地址的协议、主机和端口完全一致，不能包含路径、查询参数或末尾斜杠。HTTP 可以使用，但不会加密令牌和控制数据，部分浏览器的麦克风/WebRTC 功能也可能受限；HTTPS 仍然建议使用，但不强制。多个公网入口可在数组中逐项填写。保存后先检查 JSON 语法，再启动服务：

```bash
sudo node -e "JSON.parse(require('fs').readFileSync('/var/lib/tx5dr/config/auth.json', 'utf8')); console.log('auth.json OK')"
sudo tx5dr start
```

如果 `/etc/tx5dr/config.env` 中的 `TX5DR_CONFIG_DIR` 已被修改，请编辑该目录下的 `auth.json`。Docker Compose 默认对应宿主机的 `./data/config/auth.json`，修改前应先停止容器。

### 服务关系

Linux 服务器版并不是单个独立进程。一键安装脚本会自动安装并编排以下几个组件：

- `tx5dr`：后端应用、Web API，以及内置的 `rtc-data-audio` WebRTC DataChannel 端点
- `nginx`：对外反向代理与 HTTPS 入口

`install.sh` 与 `tx5dr` 命令行会负责这些组件的安装、配置、诊断、防火墙检查和联动重启。实时语音默认使用 UDP `50110` 上的 `rtc-data-audio`，并自动以 `ws-compat` 作为 TCP 回退路径。

### 系统要求

- **Debian 12+**（推荐）或 **Ubuntu 22.04+**
- **Node.js 22+**（安装脚本自动安装）
- **nginx**（自动安装）
- **实时语音 UDP**：默认放行 `50110/udp`，也可在 `/etc/tx5dr/config.env` 中设置 `RTC_DATA_AUDIO_UDP_PORT`
- 语音通联功能需要 **HTTPS**（在 `/etc/nginx/conf.d/tx5dr.conf` 中配置 SSL）
- 如使用 FRP 或静态 NAT，将一个公网 UDP 端口映射到服务器 UDP 端口，然后在“系统设置 > 实时音频 > WebRTC Data Audio 外部 UDP 地址”中填写公网主机名/IP 和端口
- 下载源覆盖开关：如需强制指定源，可在 `/etc/tx5dr/config.env` 中设置 `TX5DR_DOWNLOAD_SOURCE=github|oss|auto`
- 现在支持从“系统设置 > 性能诊断”发起仅针对 `server` 子进程的 CPU Profile；也可在 `/etc/tx5dr/config.env` 中设置 `TX5DR_SERVER_CPU_PROFILE=1` 做手动覆盖。不会影响 nginx、Electron 主进程或其他子进程
- CPU Profile 文件只有在后端 `server` 正常退出时才会写出，请使用 `sudo tx5dr restart` 或 `docker restart tx5dr` 这类正常重启方式，不要强制 kill
- 结果文件统一写入托管运行目录下的 `logs/diagnostics/cpu`。Linux service 默认是 `/var/lib/tx5dr/logs/diagnostics/cpu`；官方 Docker 容器内是 `/app/data/logs/diagnostics/cpu`，宿主机对应 `./data/logs/diagnostics/cpu`

---

## Docker

镜像：`boybook/tx-5dr:latest`（[Docker Hub](https://hub.docker.com/r/boybook/tx-5dr)）

```bash
mkdir -p data/{config,plugins,logs,cache,realtime}
docker compose pull
docker compose up -d
# 访问：http://localhost:8076
docker exec tx5dr cat /app/data/config/.admin-token
```

管理员明文令牌会继续保存在仅当前用户可读的 `.admin-token` 中。Electron 创建的窗口改用短时、一次性浏览器授权码，不再把永久令牌放入 URL。升级不会自动轮换现有令牌，也不会重写历史日志；如果旧日志可能曾暴露令牌，请在 **设置 > Token 管理** 中重新生成系统令牌。

以上命令会默认启用 `rtc-data-audio`，并以 `ws-compat` 作为回退路径。默认 compose 会暴露 `8076/tcp`、`8443/tcp` 和 `50110/udp`。如使用 FRP 或静态 NAT，将一个公网 UDP 端口转发到 `50110/udp`，再到实时音频设置页填写公网端点。

完整部署指南（设备映射、串口配置、音频配置、故障排查）请参阅 **[docker/README.md](docker/README.md)**。

镜像发布详情：[GitHub nightly-docker](https://github.com/boybook/tx-5dr/releases/tag/nightly-docker)。

---

## 开发

仓库安装、验证要求和贡献边界见
**[CONTRIBUTING.md](CONTRIBUTING.md)**；当前维护的工程契约与研究索引见
**[docs/README.md](docs/README.md)**。

### 前置要求

- Node.js 22+、Yarn 4+（Berry）、Git
- 各平台构建工具（见下方）

### 安装

```bash
git clone https://github.com/boybook/tx-5dr.git
cd tx-5dr
yarn install
```

### 运行

```bash
# 浏览器模式（server + web）
yarn dev
# → http://localhost:8076（或下一个可用端口）

# Electron 模式
yarn dev:app
```

- `yarn dev` / `yarn dev:app` 会直接启动内置实时语音栈；信令入口为同源 `/api/realtime/rtc-data-audio`
- 开发模式默认使用固定 UDP `50110`（可用 `RTC_DATA_AUDIO_UDP_PORT` 覆盖）
- 如果当前平台无法加载 `node-datachannel`，后端仍会启动，并只提供 `ws-compat` 回退路径

### 构建

```bash
yarn build           # 构建所有包
yarn build:package   # Electron 打包
yarn package:deb     # 服务器 deb 包（需要 fpm）
```

### 平台依赖

<details>
<summary>Linux (Ubuntu/Debian)</summary>

```bash
sudo apt-get install -y \
  libasound2-dev libpulse-dev \
  build-essential python3-dev pkg-config \
  libx11-dev libxrandr-dev libxinerama-dev libxcursor-dev libxi-dev libxext-dev
```
</details>

<details>
<summary>macOS</summary>

```bash
brew install cmake fftw boost gcc pkg-config
```
</details>

<details>
<summary>Windows</summary>

安装 Visual Studio 2022（含 MSVC 工具链）。Native 模块可能需要 MSYS2/MinGW-w64。
</details>

---

## 项目结构

```
tx-5dr/
├── packages/
│   ├── contracts/       # Zod Schema 和 TypeScript 类型
│   ├── core/            # 运行时无关的工具函数和 API 客户端
│   ├── server/          # Fastify 后端 + 数字电台引擎
│   ├── web/             # React 前端（Vite）
│   ├── electron-main/   # Electron 主进程
│   └── electron-preload/# Electron 预加载脚本（沙箱）
├── linux/               # 服务器部署（systemd、nginx、安装脚本）
├── docker/              # Docker 配置（nginx、supervisor、入口脚本）
├── scripts/             # 构建和打包脚本
└── .github/workflows/   # CI：electron-release、server-release、docker-release
```

## 技术栈

基于 Node.js 构建，性能关键部分以**原生 C/C++/Fortran 二进制**运行 —— FT8 编解码（WSJT-X）、音频 I/O（RtAudio）、电台控制（Hamlib）、FFT 处理均为原生代码，非 JavaScript。

- **后端**：Fastify、WebSocket、XState v5 状态机、独立工作进程（并行 FT8 编解码）
- **前端**：React 18、HeroUI、WebGL（频谱）、i18next
- **原生二进制**：WSJTX-lib（FT8/FT4 编解码）、Audify（RtAudio）、Hamlib（CAT 控制）、SerialPort
- **构建**：Turborepo、Yarn 4 工作区、electron-builder

### 核心原生 Node.js 扩展

TX-5DR 依赖多个原生 Node.js 扩展实现实时电台操作，其中大部分作为本项目的配套组件维护：

| 包名 | 说明 | 仓库 |
|------|------|------|
| [wsjtx-lib](https://www.npmjs.com/package/wsjtx-lib) | FT8/FT4 编解码器（WSJT-X Fortran 核心） | [boybook/wsjtx-lib-nodejs](https://github.com/boybook/wsjtx-lib-nodejs) |
| [hamlib](https://www.npmjs.com/package/hamlib) | Hamlib Node.js 绑定（CAT 电台控制） | [boybook/node-hamlib](https://github.com/boybook/node-hamlib) |
| [icom-wlan-node](https://www.npmjs.com/package/icom-wlan-node) | ICOM WLAN（IC-705 WiFi）控制协议 | [boybook/icom-wlan-node](https://github.com/boybook/icom-wlan-node) |
| [rubato-fft-node](https://www.npmjs.com/package/rubato-fft-node) | 高性能 FFT + 采样率转换 | [boybook/rubato-fft-node](https://github.com/boybook/rubato-fft-node) |
| [@openwebrx-js/api](https://www.npmjs.com/package/@openwebrx-js/api) | OpenWebRX 客户端 API（SDR 接收机集成） | [boybook/openwebrx-js](https://github.com/boybook/openwebrx-js) |
| [audify](https://www.npmjs.com/package/audify) | RtAudio 绑定（低延迟音频 I/O） | [almoghamdani/audify](https://github.com/almoghamdani/audify) |

## 许可证

GNU General Public License v3.0 —— 详见 [LICENSE](LICENSE)。

插件 SDK 相关的包以 MIT 协议发布，第三方插件可以自选许可证：`@tx5dr/plugin-api`、`create-tx5dr-plugin`、`@tx5dr/core`、`@tx5dr/contracts` 和 `@tx5dr/rigctld-server`，各包目录下附有各自的 `LICENSE` 文件。
