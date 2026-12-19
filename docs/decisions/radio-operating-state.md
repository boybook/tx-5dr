# 调频后如何确认收发工作状态：FT-891 跨波段与 CW 模式问题

状态：**已落地（采用非阻塞提示策略）**。第 1 至 3 节记录原始调查；经可用性复审后，保留了 CW 预设与模式保活、FT-891 保护、调频模式前置校验、Hamlib 实时读回（禁用默认 1s C 缓存）以及 Fake It 拨盘读回确认，同时将“自动发射阻断 + 人工确认审批”收口为前端非阻塞异频提示（明确检测到 Split 开启尤其是跨波段异频时提醒用户核对并提供一键关闭，不阻断正常通联）。当前实现边界见[服务端工作状态与发射核对](../architecture/server-startup.md)和[无硬件测试证据](../architecture/station-testing.md)。

**需要评审的决定：** 用户改了接收频率后，服务端凭什么允许下一次自动发射？建议把“接收频率已确认”和“发射路径符合本次意图”作为两个独立结论。前者成立、后者不成立时，允许接收，保留用户的异频设置，暂停自动发射并说明原因。

例如，用户在 FT8 从 15 米切到 20 米，期望同频收发。即使电台回读了 14.074 MHz，若发射仍指向 21.074 MHz，接收调频可以成功，发射许可必须拒绝。反过来，若用户**明确选择**了这样的异频组合，两者不同本身就不是错误。**这个例子说明系统必须能区分的两种情况，不是对现场的复原。**

## 1. 问题是怎样暴露的

### CW：输入频率和进入模式走了不同路径

第一份反馈是 CW 没有预设，手动输入频率后电台跳回 USB。检查发现：

- [默认预设与旧配置补全](../../packages/server/src/radio/FrequencyManager.ts)都没有 CW。[CW 控件](../../packages/web/src/components/cw/CWFrequencyControl.tsx)中的 14.000 MHz 是显示回退值，不是预设，也不是首次进入 CW 时应自动写入的频率。[预设编辑器](../../packages/web/src/components/settings/FrequencyPresetAddModal.tsx)的模式列表缺少 CW、RTTY，初始调制模式为 USB。
- [顶部控制栏](../../packages/web/src/components/radio/control/RadioControl.tsx)按 `engineMode` 显示 CW，但自定义输入取 `currentMode.name`，缺失时回退 FT8。[逐位调频](../../packages/web/src/components/keyboard-mode/ModeFrequencyControl.tsx)传应用模式 CW，不指定电台调制模式。[调频路由](../../packages/server/src/routes/radio.ts)优先使用请求中的模式。
- [进入 CW](../../packages/server/src/DigitalRadioEngine.ts)和[连接恢复](../../packages/server/src/radio/PhysicalRadioManager.ts)会选择已保存的调制模式或 CW；[普通调频策略](../../packages/server/src/radio/frequencyRadioMode.ts)在 CW 未指定 `radioMode` 时不写模式。跨波段后即使电台改变了模式，普通调频也没有同等的保持语义。

**预设缺失已确认，USB 的触发路径未确认。** 正常切入 CW 时引擎也会更新 `currentMode`。仅凭前端回退分支，不能断言现场发了 FT8 请求；即使发了，也要看 Profile 是否要求写 USB。需要同一次请求的模式上下文、最终写入计划和电台回读才能区分。

### FT-891：接收调频和发射路径可能分离

另一份反馈来自 FT8。用户从 15 米切到 20 米后观察到功率跳动，驻波表现像原波段，怀疑还在 15 米发射。对应服务端诊断来自 Windows x64 桌面版 **1.0.4**（`e53aff0`），串口 CAT，Yaesu FT-891，Hamlib 型号 1036。下表只保留与问题有关的脱敏事件，时间为北京时间。

| 顺序 | 记录到的事实 | 不能据此推出 |
| --- | --- | --- |
| 15:45、15:46、15:51 | 三次连接初始化均报告恢复数字模式拨盘频率 21.074 MHz，没有记录目标调制模式 | 随后每次操作都在 15 米，或当时一定执行了写模式 |
| 16:02 至 16:04 | 多次读当前 VFO 返回“不支持”，其中两次随后清空了时隙缓存 | 哪一次就是用户报告的跨波段动作，或目标一定是 14.074 MHz |
| 16:24 以后 | 再次出现同类告警，随后有发射音频播放。该时段软件输出电平相对稳定，未见播放写入失败 | 电台实际射频功率稳定，或音频后端、ALC、天线匹配一定正常 |

整个诊断窗口有 9 次当前 VFO 关联失败。能力探测列出 `split_enabled`，只表示存在该能力，**不表示 Split 当时已打开**。队列告警快照也没有显示关键命令积压。日志缺少同一操作的目标频率、最终 A/B 状态、Split 取值和发射路径，无法确定是否真的跨波段误发。驻波与功率都不是频率测量。

两份反馈的共同点是**软件缺少证明目标状态已经成立的证据**。没有证据表明两者来自同一硬件故障，或同一条 USB 写入命令。

## 2. 当前系统在哪里丢失了信息

下述串口与调频路由逻辑在现场版本 `e53aff0` 与审阅基线 `00d5ad9f` 一致。CW 前端分析以审阅基线为准。

1. `POST /radio/frequency` 解析模式和 Profile，构造[复合请求](../../packages/server/src/radio/connections/IRadioConnection.ts)。请求包含频率、模式和带宽，没有描述这次操作是只调接收、要求同频，还是要维持一个明确的异频目标。
2. [HamlibRuntime.applyOperatingState](../../packages/server/src/radio/connections/hamlib/HamlibRuntime.ts) 在连接串行队列内尝试绑定当前 A/B。无法读取时，`resolveYaesuTargetVfoForCorrelation()` 返回空，改用当前 VFO 写入。请求包含模式时会先写频率、写模式、再写频率；Split 开启时还可能同步 TX 模式。**同步模式不等于确认 TX 频率。**
3. 未取得目标 VFO 回读时，[PhysicalRadioManager.confirmFrequencyAfterWrite](../../packages/server/src/radio/PhysicalRadioManager.ts) 有限重读 `getFrequency()`。它可以确认当前拨盘读值，但没有同时确认 Split 和 TX 拨盘。即使 A/B 关联成功，单个目标 VFO 的回读也不足以证明 TX 路径。
4. 当前模式确认也存在信息损失：管理器在缺少 `modeConfirmed` 时可回退到 `modeApplied`；路由发布快照时按有无 `modeError` 推导确认，可能掩盖显式回读不符，甚至把未请求的模式标为已确认。
5. [数字发射的虚拟频差判断](../../packages/server/src/DigitalRadioEngine.ts)依赖 `isSplitEnabled()` 的能力缓存。缓存缺失或某些查询失败会表现为 `false`。这适合做展示提示，不足以证明硬件 Split 已关闭。

现有[串口回归测试](../../packages/server/src/radio/__tests__/HamlibConnection.test.ts)明确要求：普通 `setFrequency()` 不探测 Split，也不把 RX 频率镜像到 TX。这个约束应保留。需要增强的是**有收发意图的复合操作和发射前校验**，不是让底层每一次频率写入都顺带改变 TX。

## 3. 电台和上游软件给出的线索

### FT-891 与 Hamlib

Yaesu《FT-891 Advance Manual》“Split-Frequency Operation”一节（英文版第 49 页）说明 A/B 可以分属不同波段。现场版本依赖 `node-hamlib 0.7.9`，其 [Windows 构建配置](https://github.com/boybook/node-hamlib/blob/27a7742b87be2e16b51769dbe40fb9c8172b4636/.github/workflows/build.yml#L13)指定 Hamlib 4.7.1。以下为该版本源码行为，不是对用户机器上 DLL 或固件的实测。

| 核对点 | 驱动行为 | 对诊断的意义 |
| --- | --- | --- |
| [能力表](https://github.com/Hamlib/Hamlib/blob/4.7.1/rigs/yaesu/ft891.c#L295-L315) | 没有注册通用 `get_vfo` / `set_vfo`，但有频率寻址与独立 Split 接口 | `getVfo()` 不支持符合后端特性，不能据此认定断线、单 VFO 或 Split 关闭 |
| [读取 Split](https://github.com/Hamlib/Hamlib/blob/4.7.1/rigs/yaesu/ft891.c#L435-L467) | 驱动依据 Split 状态返回 TX 为 A 或 B | 可以独立查询发射路径；仍需核对对应拨盘频率，不能只看一个开关 |
| [两种模式写入](https://github.com/Hamlib/Hamlib/blob/4.7.1/rigs/yaesu/ft891.c#L541-L624) | 普通模式写入会设置 A 并复制 A 到 B；Split 模式写入会先保存 B 频率，复制后再恢复它 | 一次写模式可能改变另一个 VFO。后一次保存的是**当时**的 B，不能保证找回首次写模式前的 B |

据此，优先验证三种可区分的解释：

| 假设 | 需要看到的证据 |
| --- | --- |
| RX 已到新波段，硬件 Split 仍指向旧 TX | 同一会话内，最终 RX 在新波段、Split 开启、选中的 TX 拨盘仍在旧波段。仅 B 留在旧波段但未被选中，不支持此解释 |
| 跨波段记忆或驱动模式写入改变了状态 | 对比写频后、写模式后、最终稳定时的模式及 A/B 差异。若本次没有写模式，不能把驱动复制归为本次原因 |
| 软件虚拟频差与硬件状态冲突，或旧操作晚到 | 对齐拨盘偏移、恢复、会话代次和操作编号。正常虚拟频差本身不足以解释整个波段的差距 |

若收发路径读值始终符合目标，应另查功率波动，不能继续用 Split 假设解释全部症状。CAT 只能说明电台报告的状态，不能独立证明实际辐射频率。

### WSJT-X 与 JTDX

对照下列固定提交的 `HamlibTransceiver.cpp`，两者采用了相近的设计：

| 问题 | WSJT-X | JTDX | 借鉴点 |
| --- | --- | --- | --- |
| 有 A/B 但无法查询当前 VFO | [启动探测](https://github.com/WSJTX/wsjtx/blob/967c85a6119110788b0df3782cf796485b2cee14/Transceiver/HamlibTransceiver.cpp#L662-L679) | [启动探测](https://github.com/jtdx-project/jtdx/blob/2a0e2bea8c66c9ca94d2ea8034cf83a68cfa40eb/HamlibTransceiver.cpp#L518-L535) | 将明确的“不支持”与通信错误分开，`one_VFO_` 描述寻址限制，不是物理 VFO 数量 |
| 跨波段后模式可能变化 | [接收调频](https://github.com/WSJTX/wsjtx/blob/967c85a6119110788b0df3782cf796485b2cee14/Transceiver/HamlibTransceiver.cpp#L900-L945) | [接收调频](https://github.com/jtdx-project/jtdx/blob/2a0e2bea8c66c9ca94d2ea8034cf83a68cfa40eb/HamlibTransceiver.cpp#L864-L903) | 先调频；目标模式明确且可读时核对模式，不符才按模式、频率、模式的顺序重设 |
| 需要异频或退出异频 | [发射频率](https://github.com/WSJTX/wsjtx/blob/967c85a6119110788b0df3782cf796485b2cee14/Transceiver/HamlibTransceiver.cpp#L947-L1058) | [发射频率](https://github.com/jtdx-project/jtdx/blob/2a0e2bea8c66c9ca94d2ea8034cf83a68cfa40eb/HamlibTransceiver.cpp#L904-L1016) | 独立表达 TX 频率与 Split 意图，不从一次 RX 写入猜测 TX 应如何变化 |

这些实现证明跨波段模式恢复是值得处理的兼容性问题，不能证明此次 FT-891 的固件自动改了模式。也不建议照搬固定重复写入顺序：在有 A/B 复制副作用的后端，重复写模式可能破坏用户的独立 TX 设置。

## 4. 建议的职责与数据流

**策略决定目标，连接负责执行和取证，发射协调器决定是否可以开始发射。** 复用已有所有者，不增加第二套连接管理器或发射状态机。

```mermaid
flowchart TD
    UI[手动输入、预设、逐位调频、频谱] -->|意图和预期上下文| API[服务端校验权限和当前工作模式]
    API --> Policy[工作状态策略]
    Restore[模式切换、启动和重连] --> Policy
    Policy -->|本次目标| Manager[PhysicalRadioManager]
    Manager -->|复合操作| Queue[连接串行队列：观察、必要写入、最终回读]
    Queue -->|按字段返回观察结果| Manager
    Manager --> Bridge[RadioBridge 和现有状态快照]
    Bridge --> Store[Web Store]
    Manager -->|同一会话的必要观察值| Ready[TxReadiness 纯内存判定]
    Ready -->|就绪状态与受阻原因| Store
    Ready --> Lease[PhysicalTxCoordinator]
    Lease -->|不一致或未知| Block[保留接收，拒绝本次自动发射]
```

### 4.1 用户要改变什么

服务端用当前 Profile、已完成切换的应用模式和用户的明确选择生成目标。`engineMode` 决定运行资源，应用模式区分 FT8、FT4、CW 等，`radioMode` 描述电台调制。三个值不互相替代。将现有 `frequencyRadioMode.ts` 扩展为无 I/O 的策略函数；路由、模式切换和连接恢复共享规则，各自仍负责自己的生命周期。

| 操作或配置 | 目标与边界 |
| --- | --- |
| 单纯调 RX | 不代表授权修改 TX 或关闭 Split。若收发关系变化，旧的自动发射确认立即失效 |
| FT8 / FT4 普通同频 | 目标 TX 拨盘与 RX 拨盘一致；调制仍遵守 Profile 的 `none`、`usb`、`usb-data`。`none` 不授权写模式 |
| 明确的硬件 Split | 独立保存本次允许的 TX 目标，验证实际 TX 选择与拨盘。没有明确 TX 目标时不从旧 B 值推定用户同意 |
| 虚拟频差（Fake It） | 确认硬件 Split 关闭，使用已确认的 RX 基频和本帧偏移。偏移只属于该次发射，结束后恢复并确认，不能写进逻辑频率或历史 |
| CW | 明确选择的兼容模式优先，其次保留已确认的 CW / CW-R，再取有效 CW 记忆，最后才默认 CW。首次无记忆保留当前已确认频点。拒绝把历史 USB 当成 CW 目标 |
| RTTY、语音、图像 | RTTY 由现有配置推导；语音普通调频保留用户调制选择；语音和图像预设保留现有显式模式及附加参数语义 |

表中比较的是**拨盘频率**，不是 FT8 音频频率或最终射频信号频率。XIT、中继偏移等会影响发射的设置不能被误当成同频证明；有影响而不能判断时明确给出未知原因。未要求控制的调制模式标为“不要求”，与“请求过但没有确认”分开。

### 4.2 电台实际接受了什么

1. **接收请求。** Web 的显示、预设筛选和提交使用同一工作模式上下文。`expectedMode` 是前置条件，不切换引擎。切换中或上下文冲突时拒绝写入；客户端取消旧防抖任务，服务端复用现有会话与操作顺序检查。仅比较模式名无法识别 FT8 → CW → FT8 的所有旧请求，不能将其视为完整的防重放机制。RX 权限不隐含 TX 写权限。
2. **解析能力。** 区分当前 VFO 查询、Split 读写与 TX 频率读取。只有明确的能力缺失或未实现才在本会话记为 `unsupported`。不能将 [可恢复错误](../../packages/server/src/radio/optionalRadioError.ts)中的协议错误、非法参数、超时或缺少初始推送永久降级；本次为 `unknown`，后续可重测。写失败不能取消独立的读能力。
3. **串行执行。** `PhysicalRadioManager` 复用 `applyOperatingState()`，由连接在同一队列任务内完成必要的前读、写入和最终回读。写频后模式已匹配则不重写。普通 `setMode` 不隐式调用 `setSplitMode`；即便如此，若后端自身会复制 A 到 B，不能保护独立 TX 时仍需停止该写入并返回原因。协议差异留在适配器或协议库内，不在路由中硬编码 FT-891。
4. **形成结果。** 管理器统一保存必要观察值、连接代次和观察时间；Split 区分 `off`、`on`（TX 可能未知）、`unsupported`、`unknown`。能力面板与虚拟频差共用这份观测。更新一个字段不能让其他旧值变新鲜。显式不符优先于命令成功，未请求或仅应答不能标为回读确认；必要纠正次数与耗时均有界。
5. **发布与保存。** 沿用 `operationId`、`connectionGeneration`、`revision` 和 `RadioBridge`。只更新已确认的对应记忆；离线选择保留为待恢复意图，不生成物理确认。即使 RX 频率未变，TX 路径或确认结果改变也要发布，不因此清空解码历史。

### 4.3 下一次自动发射是否放行

[PhysicalTxCoordinator](../../packages/server/src/transmission/PhysicalTxCoordinator.ts) 仍是物理发射租约的所有者。自动数字发射只在准备阶段按剩余时隙预算刷新必要状态。`validateStart()` 会多次运行，包括偏移后、PTT 启动后和音频替换时，必须保持零 CAT I/O；在原有校验之外只执行纯内存的就绪判定。

| 本次同频目标为 14.074 MHz | 结论 | 用户可见行为 |
| --- | --- | --- |
| RX 已确认，硬件同频路径已证实，所需模式满足 | 本项检查通过 | 仍须满足原有身份、权限、时隙、连接和故障检查 |
| RX 已确认，Split 开启且 TX 指向 21.074 MHz | 不匹配 | 显示实际 RX/TX，暂停自动发射；不替用户关闭 Split 或覆盖 B |
| RX 已确认，Split 查询超时或无法识别 TX 路径 | 未知 | 提示“接收频率已确认，发射路径未确认”，拒绝本次自动发射 |
| CAT 明确不支持查询，且没有固定同频依据 | 默认受阻 | 提示需要人工核验；核验不将物理状态改为 OFF |
| 虚拟偏移可能已写入且未确认恢复 | 待恢复 | 保留原 RX 和恢复责任，不允许新租约 |
| RX 不符、离线、旧会话或超过当前时隙预算 | 不可用 | 不发射，不把延迟返回的成功用于下一帧 |

**操作员选择。** 未声明的 Split 只向有权限的操作者提供设备支持的动作：关闭异频并重新读取（不覆盖 B），或在能读取实际 TX 时确认当前 RX/TX 组合。确认绑定操作者、Profile、会话和目标；路径、模式、权限或身份变化时失效。不可观测设备的人工核验也受这些限制，不能将核验结果持久化到 Profile，不能豁免 `unknown`。无 CAT 是用户主动选择的独立模式，明确提示频率与异频由人工核对，不把独立 PTT 当成模拟设备。

**虚拟频差。** 仅在有同频依据且能确认拨盘时启用，人工核验不能代替。连接队列内只核对本次偏移目标，复用本次匹配的协议推送或一次有效读回。不得使用 `getFrequency()` 在偏移期间刻意返回的逻辑 RX。写入结果不确定或目标未确认时拒绝启动 PTT；若写入可能生效，保留原 RX，优先恢复并确认，不能在异常分支直接丢弃恢复目标。

**时序约束：** 调频开始、面板改变路径、Split/VFO/模式变更、切换 Profile、断线和重连都会使相关证据失效。不能把一次成功快照永久当作发射许可。对可能在面板变化后静默失效的状态，发射前必须取得新鲜证据；不允许普通轮询缓存替代。同一连接内，最终校验和开始发射之间不得插入改变路径的写入。若状态改变或来不及确认，取消这次发射。串行队列只能约束软件操作，不能锁住物理面板。

路径不确定不等于 CAT 已断线，也不等于已发生 PTT 故障。保留接收、重新读取、停止和释放能力；不得挡住 PTT-off 或绕过现有故障保持。重新确认后只允许新的有效发射请求，不补发错过的帧。

## 5. 兼容性与诊断

- **线协议。** [REST 响应](../../packages/contracts/src/schema/api-response.schema.ts)和 [WebSocket 快照](../../packages/contracts/src/schema/websocket.schema.ts)共用频率与模式确认语义。`frequencyChanged` 不承载发射许可；`TxReadiness` 通过初始快照和独立变更事件投影就绪、检查中或受阻原因，与 `txFaultChanged` 分离。新增字段须有运行时 Schema 或解码器。旧客户端的 `mode` 不得覆盖当前模式；新客户端遇到旧服务端缺字段显示未知。最终许可由服务端执行。
- **CW 预设。** 支持模式列表不能由当前预设反推；编辑器允许跟随 CW 策略或明确选兼容变体。新配置带 CW 默认项；旧配置按版本一次性补齐缺失类别，保留自定义项和后续主动删除。频点清单另行按适用地区审定，不把展示回退值直接当预设。
- **诊断。** 对一次调频完成或发射被拒绝，按操作编号关联预期模式、目标与最终拨盘、Split、TX 选择、确认来源和失败原因。重复异常聚合，逐次协议细节仅限按需调试。无需记录呼号、消息正文、完整配置或设备路径。

## 6. 如何验证或推翻判断

| 场景 | 应当观察到的结果 |
| --- | --- |
| 模拟 FT-891：`getVfo` 不支持，但 Split 可读 | 仍能区分同频、明确异频和错误的旧 TX；不反复探测已知不支持的能力 |
| 同一 RX，分别设置 Split 关闭、开启、查询失败 | 三种结果可区分；B 留在旧波段但未选中时不误报，选中且违背意图时不发射 |
| 写频触发模式记忆，写模式触发 A/B 复制 | 模式匹配时不写；不匹配时有界处理，并检查最终状态。无法保护用户的独立 TX 时不盲写 |
| CW 手输、逐位、频谱、预设、切入和重连 | 相同上下文得到一致策略；CW-R 保留；历史 USB 被过滤；FT8 的 `none` 仍不写模式 |
| 状态确认后改面板、Profile、模式或连接；旧回读晚到 | 旧证据不能授权新租约；过期请求不写硬件；停发始终可用 |
| 虚拟频差遇到硬件 Split 未知、偏移失败或恢复失败 | 不叠加偏移，不将偏移写入逻辑频率，未恢复前不批准下一次自动发射 |
| 频率成功但模式回读不符，或仅 TX 状态变化 | REST 与快照一致，UI 显示部分成功并给出原因；不误清历史 |

单元回归应复用生产策略、连接队列、管理器和租约，只替换外部协议边界。实机验证先在**不发射**条件下对照面板与 CAT，采集同一操作前后、写频后及必要模式写入后的读值。若要认定实际射频频率，还需另行授权的受控测量；本次没有此证据。参见[站点测试边界](../architecture/station-testing.md)、[连接与状态发布](../architecture/server-startup.md)和[虚拟频差不变量](virtual-frequency-decode-history.md)。

## 7. 评审后的验证重点

1. **独立证据。** [现有对端](../../packages/server/src/station-testing/StationTestRuntime.ts)使用应用已知频率判断频道，成功 QSO 不能证明 TX 选对拨盘。应在外部设备边界记录每个 PTT 上升沿的 VFO、频率和模式。用相同 RX、不同 Split 的正反例校验记录，不能只看最终 PTT 已关闭。
2. **能力与时序。** 核对设备能否提供本次有效读回，量化串口时延和 FT4 剩余预算。不能用 Dummy 结论代替具体驱动，也不能用模拟器断言真实固件行为。
3. **范围。** 自动数字发射按上述规则检查。手动语音、CW 键控和调谐保留各自的租约语义；CW 预设与模式保持不依赖 FT-891 现场根因成立。
