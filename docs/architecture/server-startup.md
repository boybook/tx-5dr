# Server 启动与电台链路架构

**适用范围**: `packages/server`
**目标**: 固定启动流程、电台 bootstrap 与事件投影的职责边界，避免职责漂移。

## 1. 分层

Server 启动与 radio 链路按以下职责分层：

| 层 | 主入口 | 负责 | 不负责 |
|---|---|---|---|
| Facade | `DigitalRadioEngine` | 组装系统、阶段化初始化、对外 API、模式切换 | 资源细节、radio bootstrap、事件投影 |
| Lifecycle | `EngineLifecycle` | 资源蓝图、启动/停止顺序、引擎状态机、回滚 | 连接后预热、频率恢复、CAT 细节 |
| Radio Session | `PhysicalRadioManager` | 连接会话、bootstrap、后台任务激活、统一 radio 编排 | 资源排序、前端广播、协议细节散落到外层 |
| Physical Power | `RadioPowerController` | 电台物理电源事务、control-only 唤醒、可选引擎联动 | 表达 TX-5DR 软件引擎自身状态 |
| Projection | `RadioBridge` | 把 radio 状态投影到 `engineEmitter`、处理断线恢复 | 连接后写频、radio 预热、底层协议调用 |

快速判断：

- 组装系统 → `DigitalRadioEngine`
- 定义资源如何启动 → `EngineLifecycle`
- 连接成功后与电台对话 → `PhysicalRadioManager`
- 电台物理开机/关机/待机 → `RadioPowerController`
- 把状态通知外界 → `RadioBridge`

重要约束：`power` 永远指物理电台电源，不指 TX-5DR 软件引擎启停。软件引擎只有 `idle/starting/running/stopping`；电台电源、CAT 连接、软件引擎是三条独立轴线，只允许 `RadioPowerController` 做显式策略联动。

`idle` 也可能携带一次失败的清理结果。生命周期 `stop()` 必须根据到达目标状态时的
错误确认结果，不能只等状态名。停止先移除发射生产者，再确认物理租约释放，并通过
既有维护栅栏阻止设备操作与清理并发；随后关闭音频、按逆序停止资源，最后按停止
范围断开 CAT。CAT 会话仍在时，PTT 未知态、尚未结束的设备操作或资源停止失败均拒绝
停止请求，保留当前 Profile 和可供恢复的 CAT 会话。CAT 会话已经丢失时（重连中或已
断开）没有任何手段能确认 PTT-off，此时停止照常关闭软件资源，未解决的物理租约继续
阻止所有发射路径，直到重连后的 PTT-off 重试成功，或操作员经
`POST /api/radio/ptt/resolve-unconfirmed` 确认电台未在发射（电台在线时该接口只重试
释放，不接受人工确认）。Profile 激活即使从 `idle` 开始也必须等待这一清理过程，物理
电源操作切换 Profile 时也遵守这一契约；重启同样先重试失败的清理。

发射中电台连接丢失时，`RadioBridge` 在本次断线的第一个故障点（通常是进入
RECONNECTING）立即停止 PTT，并发出一次 `radioDisconnectedDuringTransmission`；
同一次断线以 DISCONNECTED 结束时不重复发出。

发射故障由 `TxFaultMonitor` 独占。物理发射窗口内（PTT 非 `idle`，或刚回到 `idle`
5 秒内）出现电台连接被动丢失（进入 RECONNECTING；主动 `disconnect()` 不计入）、发射音频设备丢失（`device-loss` /
`driver-failure`）或 PTT-off 未确认，即判定为一次发射故障（典型原因是射频回授）：
`PhysicalTxCoordinator` 拒绝所有来源的新发射租约，操作员也不能在锁定期间启动。
纯发射音频输出丢失时，已运行的数字操作员保持启用，保持期间的发射请求被丢弃。
CAT 断连时，`RadioBridge` 通过 `RadioOperatorManager` 保存已运行的数字操作员意图，
重连后在完整时隙边界重新校验并恢复仍有效的意图。PTT 进入 `unknown` 时停止自动化并取消恢复意图。

链路故障自动解锁要求物理发射回到 `idle`，且本次中断的链路均已恢复。CAT 需要重连成功并完成
PTT-off 安全检查，音频需要原设备的新输出流就绪。重连期间引擎暂停导致音频进入 `IDLE` 时，
保留故障输出流编号。单独的 PTT 未确认故障需先完成上面的 PTT 确认流程，再经
`POST /api/radio/tx-fault/acknowledge` 手动解锁。

`TxFaultStatus` 经 `txFaultChanged` 广播，并在初始状态中下发给后连入的客户端。`active` 表示
当前发射锁定，`recovered` 表示已自动解锁。恢复后保留故障信号、发生时间、30 分钟内次数及
丢失的音频设备，供 RadioControl 展示。故障信号只表示该事故的历史证据，不能作为当前
链路状态。服务端另行发布 `acknowledgementReady`，只有发射处于 `idle`、无未确认 PTT
释放、CAT 故障已恢复且仍有发射锁定时为真；手动确认接口重新检查同一条件。旧版服务端
缺少该字段时，新客户端保留原先的保守判断。关闭恢复提示只影响当前页面。

资源管理器尝试停止全部已启动资源后汇总抛出失败，保留失败资源供重试，并禁止清空
其注册。超时的停止仍由同一 Promise 持有；重试等待原操作结束，不并发再次调用
资源的停止方法。启动回滚遵守相同的资源保留规则。

## 2. 启动时序

### 2.1 Server 初始化

1. `server.ts` 调用 `DigitalRadioEngine.initialize()`
2. `DigitalRadioEngine` 按 phase 初始化运行时、领域服务、子系统装配与模式恢复
3. `EngineLifecycle.start()` 才真正启动资源

### 可选图像模块的故障边界

`DigitalRadioEngine` 只组装图像存储与服务；`ImagePersistenceCoordinator` 负责五类
图像元数据的兼容迁移、恢复和统一健康状态。初始化结果可以等待，但其成功与否
不得决定核心 Server readiness。存储失败必须转换为图像模块不可用状态，不能沿
`initializeRuntimePhase → createServer` 抛出并终止进程。

图像存储全部可用后才整理历史关联并允许业务操作。故障状态下 HTTP 状态查询、
WebSocket 状态快照和其他模式仍可用；图像 HTTP 操作返回 503，图像 WebSocket
命令返回明确拒绝结果，且不得取得播放资源或发射许可。HTTP 路由和服务入口共同
执行这条边界，不能仅靠前端禁用按钮。

`ImageRadioService` 的可选资源启动边界包括纸带目录初始化、解码器初始化和
监听器注册；失败必须清理已有资源并发布 unavailable，不能让恢复的 SSTV/FAX
模式阻塞整个软件引擎启动。存储健康与原生编解码器可用性是独立事实。

持久化恢复策略见 [Persistence durability](persistence-durability.md)。核心鉴权、
授权和电台配置仍严格校验，不能通过全局 catch-and-reset 实现可选模块容错。

### 2.2 Radio 资源启动

`radio` 永远是最高优先级资源，固定路径如下：

1. `EngineLifecycle` 调用 `radioManager.applyConfig()`
2. `PhysicalRadioManager` 驱动 radio state machine 进入 connecting
3. `PhysicalRadioManager.doConnect()` 固定分四段：
   - `prepareConnectionSession`
   - `openConnectionSession`
   - `bootstrapConnectedSession`
   - `activateConnectedSession`
4. 只有 `bootstrapConnectedSession()` 完成后，才允许启动后台任务与轮询
5. `PhysicalRadioManager` 发出 `connected`
6. `RadioBridge` 投影连接状态，并在需要时恢复运行态

## 3. Bootstrap 与 Activation

### 3.1 Bootstrap

`PhysicalRadioManager.bootstrapConnectedSession()` 是唯一合法的“连接后一次性初始化”入口。

当前顺序：

1. `waitForConnectionSettle`
2. `readTunerCapabilities`
3. `restoreSavedFrequencyIfAvailable`
4. `capabilityManager.onConnected`
5. `captureInitialFrequency`（仅在未恢复保存频率时）

适合放进 bootstrap 的动作必须同时满足：

- 只在连接成功后执行一次
- 会直接访问底层 radio
- 必须早于后台 polling

### 3.2 Activation

activation 负责长生命周期后台行为，只能在 bootstrap 完成后开始。

典型内容：

- `startBackgroundTasks()`
- meter polling
- frequency monitoring
- 其他周期性观察流

## 4. Radio I/O 规则

### Hamlib 宿主边界

`HamlibConnection` 是固定的连接门面。唯一的 `HamlibRuntime` 持有原生实例、
机型适配、CAT 串行队列、仪表轮询和频谱控制；LocalTransport 与 ProcessTransport
只改变运行位置。Profile 的 `hamlibExecutionMode` 可选 `process` 或 `in-process`，
旧配置缺省使用 `process`，模式在新连接会话创建时应用。

独立宿主通过 Node `fork()` 与 `advanced` 二进制 IPC 运行。操作目录中的运行时
schema 是调用白名单；请求、结果、事件与快照均绑定宿主代次。同步查询读取门面
快照，原生 I/O 仍由 Runtime 的唯一队列调度。频谱帧保留一个正在发送帧和一个
最新待发送帧，旧会话消息不能更新新连接。不符合 schema 的单个遥测帧或事件在 worker
内丢弃，错误诊断上下文降级为可传输的字符串；只有超时、全局锁超时、宿主退出或
协议信封损坏才使宿主失效。

原生调用的开始、结束与时限由 `HamlibNativeMonitor` 记录；父进程同时监督执行
进展和心跳，心跳正常不能掩盖原生调用挂起。等待超时使旧 Runtime 永久失效，
不会释放该实例继续执行新 I/O。独立宿主必须确认退出后才能创建替代进程；进程内
宿主失效后需要重启服务。worker 没有自己的重连循环，重建继续由
`PhysicalRadioManager` 的会话流程负责：非主动断线按 2/4/8/16/30 秒退避后以
60 秒间隔持续重连，不设次数上限，直到电台恢复或用户停止重连。宿主致命故障即使
发生在电源操作或主动断开窗口内也会触发重建，不能让状态机停在已失效的门面上。
开机 `setPowerstat` 的时限为 60 秒，容忍 ICOM 等机型较慢的唤醒。

电台型号与配置项查询经过相同宿主边界，父进程缓存解码后的元数据，无活动连接
时使用短生命周期宿主。普通服务启动不加载 Hamlib 原生模块。为保持公开 Plugin API
兼容，明确使用 `host:hamlib` Rotator 的插件仍会按需在 Host 进程加载其原生依赖；
该 Rotator 实例不属于电台 CAT worker 的恢复范围。

宿主故障先撤销旧发射意图与音频帧。新会话必须确认电台未在发射：PTT-off 被应答，
或电台明确拒绝该命令（command rejected / not implemented / feature not available，
不含可能来自乱码应答的 protocol error）且读回为 RX（无读回的机型 Hamlib 返回
缓存值，因此静默失败不能用读回豁免）；读回因 CAT 队列繁忙被跳过时短暂重试。随后清理物理发射
租约，`RadioBridge` 才恢复引擎并确认恢复。确认前维护门禁丢弃全部发射请求，但不
拒绝用户启停操作员，手动操作取代保存的意图；确认后普通发射不再受恢复门禁限制。恢复门禁独立于
模式切换、插件换频等维护窗口，故障发生在这些窗口内同样保存意图，窗口结束也不
会提前解除恢复门禁。租约未回到 idle 时物理发射协调器继续阻止键控，
`RadioBridge` 在连接保持期间按 5/10/20/30/60 秒退避重试释放，回到 idle 后继续
恢复引擎与保存的自动化意图。操作员自动化只保存启用意图，并在
引擎运行后的下一完整时隙通过现有 Host 重新决策；旧命令不重放。引擎重启较慢时
意图继续等待；停止引擎、用户停止、配置或 Profile 变化、策略门禁变化会取消相应
恢复。语音按键、测试音和旧 CW 消息不自动恢复。终止 worker 不代表物理 PTT 已经
释放。

正常关闭独立宿主时先请求 Runtime 断开并关闭 rig，超时后才发信号终止。SIGKILL
后未能及时确认退出的宿主会继续阻止替代宿主，直到观察到旧进程退出。父进程消失时
worker 自行有界退出；终端中断信号由父进程的关闭流程处理。

### 通用约束

这些规则适用于所有 radio 实现，尤其是老机型或串口后端：

- 所有底层 CAT/CI-V 访问必须经过连接对象自己的串行队列
- `setFrequency`、`setMode`、`setPTT` 属于关键操作，必须保守串行执行
- “切频 + 切模式”必须走 `applyOperatingState(...)` 这类复合入口，不要在上层拆开调用
- meter、capability、frequency monitoring 属于低优先级观察流；关键操作期间应直接跳过
- 观察流失败默认只记日志，不单独作为断线依据
- `connect()` 只负责建链与最小初始化，不负责偷偷启动后台 polling
- `startBackgroundTasks()` 只能在 bootstrap 完成后调用

频率和模式的跨进程状态统一通过 `PhysicalRadioManager` 的 operating-state
发布入口生成、再由 `RadioBridge` 投影为 `frequencyChanged` 快照。快照中的
`revision` 用于丢弃乱序事件，`connectionGeneration` 用于隔离旧 CAT 会话，
`confirmation` 区分 `confirmed`、`pending`、`mismatch` 和 `offline`。写入命令
返回不等于物理确认；具备读回能力的连接必须在更新 `lastKnownFrequency` 前完成
有限读回。RadioControl 及其他前端控件只消费 Store 中的快照，不在挂载时根据
保存值再次写入电台。没有保存频率时沿用当前已确认频点，只执行可用的目标
radio mode。

`POST /radio/frequency` 按已生效的应用模式规划操作。`expectedMode` 与旧版
`mode` 都是前置条件，不能切换引擎；切换中或模式冲突返回 409。CW 调频依次
考虑显式 CW 变体、可用的电台模式观测、有效的 CW 记忆和默认 CW。普通调频不
隐式写 Split TX 模式。REST 与 `frequencyChanged` 使用独立的 `modeConfirmation`：
明确读回匹配才是 `confirmed`，写入失败或读回不符为 `unconfirmed`，未请求或
仅收到命令应答为 `unknown`。

支持显式 A/B 操作的串口 Yaesu 后端在一次复合操作中解析当前 VFO，绑定频率写入、
模式写入和目标 VFO 读回；模式写入前重新选择该 VFO，以兼容 Hamlib 的当前 VFO
模式设置路径。FT-891 后端不提供当前 VFO 查询，且写模式会复制 A 到 B；它在同一
队列任务内核对当前拨盘和模式，模式已匹配时跳过不必要的写入。如果修改模式
可能破坏正在使用的独立 TX，保留已完成的调频并报告模式未确认。
rigctld 优先报告连接的物理 VFO；后端明确不支持 VFO 命令时保留单 VFO-A 握手，
拒绝切换到 B/MEM。通信故障仍返回错误，不伪装成不支持。

### 异频协调与拨盘偏移核对

Hamlib 连接默认将底层 `cache_timeout` 设为 `0`（除非用户显式覆盖），确保
Split 状态与拨盘读回均来自实时设备查询。`ModeSplitCoordinator` 负责同一连接
代次内的内存级 Split 协调：离开语音 / CW / RTTY 前快照当前 Split 与 TX 频率，
进入数字模式（含启动恢复、模式切换、数字调频及数字模式下观测到 Split 开启）
时自动关闭 Split 回归同频（发射中延后至 PTT 结束后执行，只读或写入失败的电台
单次尝试后停止重试），切回语音 / CW / RTTY 时自动恢复该模式此前保存的 Split
与 TX 频率；断连或连接代次变更时自动清空内存快照。前端仅在数字模式仍观测到
Split 开启时，于 `RadioControl` 频率行下方内联展示真实 `TX` 频率（跨波段轻度
标色）与「恢复同频」按钮作为兜底，不阻断用户操作。
虚拟频差另见[拨盘偏移与恢复](../decisions/virtual-frequency-decode-history.md)。

## 5. 新增逻辑时的放置规则

### 5.1 新增启动步骤

| 场景 | 放置位置 |
|---|---|
| 只是构造对象、接线依赖 | `DigitalRadioEngine.initialize*Phase()` |
| 是资源的一部分，需要 start/stop | `EngineLifecycle.build*ResourcePlan()` |
| 必须在 radio connect 后立即跑一次 | `PhysicalRadioManager.bootstrapConnectedSession()` |
| 只是广播已有状态 | `RadioBridge` |

### 5.2 新增 radio 能力

1. 在 `IRadioConnection` 定义接口
2. 在连接实现里完成协议适配与串行化
3. 如果需要连接后预热，由 `PhysicalRadioManager.bootstrapConnectedSession()` 编排
4. 如果只是状态广播，不要下沉到连接实现，交给 `RadioBridge`

### 5.3 电台物理电源

1. `on/off/standby/operate` 是物理电台 powerstat 目标，不得映射成 engine `start/stop`
2. 物理唤醒由 `RadioPowerController` 调用 `PhysicalRadioManager.wakeAndConnect()`；电台响应后，如 `autoEngine=true`，再显式调用 `EngineLifecycle.startAndWaitForRunning()`
3. `off/standby` 必须先确认物理电源命令成功，再停止 TX-5DR 资源并断开 CAT；命令 unsupported/invalid 时必须保持现有连接和引擎
4. `operate` 只是 Hamlib powerstat 的物理目标，不能当作“关机”或“停止引擎”
5. power 事务开始时必须停止 pending reconnect，并通过 session mutation gate 避免与 reconnect 同时打开同一串口

### 5.4 新增 radio 连接实现

至少满足以下约束：

1. `connect()` 只做建链和最小初始化
2. 后台 polling 统一通过 `startBackgroundTasks()` 启动
3. 所有控制类 I/O 必须经过串行队列
4. 复合切换必须支持 `applyOperatingState(...)`
5. `disconnect()` 必须能安全停止后台任务
6. 旧会话残留任务必须失效

## 6. 代码导航

- 启动 phase：`packages/server/src/DigitalRadioEngine.ts`
- 资源蓝图：`packages/server/src/subsystems/EngineLifecycle.ts`
- radio bootstrap：`packages/server/src/radio/PhysicalRadioManager.ts`
- physical power：`packages/server/src/radio/RadioPowerController.ts`
- 状态投影：`packages/server/src/subsystems/RadioBridge.ts`
- 连接契约：`packages/server/src/radio/connections/IRadioConnection.ts`

## 7. 守护测试

这些测试用于防止职责回流：

- `PhysicalRadioManager.test.ts`：bootstrap 在 `connected` 前完成，关键操作期间跳过监控
- `RadioPowerController.test.ts`：物理 power 目标不误触发 engine stop/start
- `EngineLifecycle.test.ts`：不同模式复用同一资源蓝图重建入口
- `RadioBridge.test.ts`：连接事件投影不执行连接期写频
- `HamlibConnection.test.ts` / `IcomWlanConnection.test.ts`：关键 I/O 串行化、复合切换与低优先级让路

## Local network announcement

After startup completes and the signal handlers are installed,
`StationDiscoveryAdvertiser` announces the station as DNS-SD `_tx5dr._tcp` when
`resolveStationAdvertisement` allows it:

- never with the `local` remote access preset;
- with the `lan` preset, by default for Electron, Linux service and generic
  servers;
- with the `public` preset, or for Docker, Android and development servers, only
  with `TX5DR_DISCOVERY=1`. `TX5DR_DISCOVERY=0` always turns it off.

The announced port is the browser-facing Web entrypoint
(`TX5DR_DISCOVERY_HTTPS_PORT`, else the supervised desktop gateway's active
HTTPS port from `TX5DR_NETWORK_ACCESS_FILE`, else `TX5DR_DISCOVERY_PORT`, the
gateway's HTTP port, `WEB_PORT` or `TX5DR_HTTP_PORT`). TXT records carry only
the version, the station instance ID and the protocol. Address records are
published under `tx5dr-<instance id prefix>.local`, never the machine's host
name, which would expose it and compete with the operating system's own mDNS
responder.

`AuthManager.onRemoteAccessChanged` re-evaluates the announcement after a saved
preset change, the desktop supervisor (including when it attaches to the external
development backend) calls
`POST /api/system/internal/refresh-discovery` whenever the local Web gateway
starts or restarts (e.g. toggling Desktop HTTPS or changing its port), and a
30-second check of the machine's addresses republishes it after a network
change. When nothing is announced, the mDNS socket is closed.

Discovery starts in the background and never blocks or fails startup. A failed
bind of UDP 5353 is logged once and closes the socket without retrying; the next
preset or address change tries again. Shutdown withdraws the announcement before
the engine stops.

## Station test composition

Station tests select external audio device ports before discovery and keep the
normal resource plan, sidecar, radio bootstrap and TX coordinator. Profile
handover must finish stopping the previous engine before switching; a failed
stop retains the previous Profile. Audio peers are independent of radio type.
See [Station testing](station-testing.md) for lifetime and physical permission.

## OpenWebRX runtime ownership

Engine-managed OpenWebRX audio input is owned by `OpenWebRXRuntimeController`
under `AudioStreamManager` and `AudioSidecarController`, not as a one-shot
optional resource in `EngineLifecycle`. Stations are resolved by stable
`openwebrx-<id>` first (with legacy `[SDR] <name>` fallback). Missing stations
and missing adapters fail explicitly instead of reporting `isStreaming = true`.
`OpenWebRXAudioAdapter` bounds handshake time, tracks receive liveness via a
watchdog (paused during profile cooldown or manual profile selection), cleans
all timers on disconnect, and emits typed failures separating retryable
disconnect/stall/backoff from unrecoverable IP bans. `OpenWebRXRuntimeController`
preserves target frequency and detail-spectrum intent across transient
reconnects until explicit engine stop. Runtime state is projected through
`AudioSidecarStatusPayload` (`sourceKind: 'openwebrx'` and `openwebrx`
snapshot) on WS handshake and state changes, and rendered independently of the
radio CAT connection status.
