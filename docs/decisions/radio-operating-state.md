# 调频状态确认、CW 模式保活与异频协调边界

## 背景

实机反馈暴露了两类问题：

1. **CW 预设与模式保持不一致**：旧版默认预设与编辑器缺少 CW，普通调频与进入 CW 路径对 CW / CW-R 的解析不一致，容易在跨波段或自定义频率后意外跳回历史 USB。
2. **异频（Split）与跨波段风险（以 FT-891 为代表）**：部分电台（如 Hamlib `ft891` 后端，型号 1036）不提供 `get_vfo` 且 `set_mode` 会隐式复制 VFO-A 到 VFO-B；Hamlib 5 默认启用的 1 秒 C 层缓存还会使 Split 与拨盘查询返回过期值；当用户在语音/CW 开启 Split 后切入 FT8/FT4，仅改接收 VFO 会留下旧波段 TX VFO。

## 核心决策与不变量

### 1. 调频前置校验与独立确认语义
- `POST /api/radio/frequency` 使用运行时 Schema（`SetRadioFrequencyRequestSchema`）校验输入；`expectedMode` 与旧版 `mode` 均为前置条件，绝不隐式切换引擎。若正处于模式切换、Profile 变更、连接代次变化或模式不匹配，返回 `409` 且不写硬件。
- REST 响应与 `frequencyChanged` 广播各自携带独立的 `frequencyConfirmation` 与 `modeConfirmation`（`confirmed` / `unconfirmed` / `unknown`）：明确读回匹配才为 `confirmed`，写入失败或读回不符为 `unconfirmed`，未请求或仅收到命令应答为 `unknown`。

### 2. CW 预设与 CW / CW-R 保活
- `FrequencyManager.CW_PRESETS` 提供 HF CW 默认预设，留空显式 `radioMode` 以跟随用户当前 CW 变体；已有自定义预设列表按 `frequencyPresetVersion` 一次性补齐 CW 类别，之后保留用户主动删改。
- CW 调频策略按固定优先级解析：**显式兼容变体（CW / CW-R） → 可用实时模式观测 → 有效 CW 历史记忆 → 默认 CW**，拒绝把历史 USB 当成 CW 目标。
- `RadioControl` 频率下拉框统一为全部模式提供「编辑预设频率...」入口（直达对应模式筛选），并监听 `frequencyPresetsUpdated` 实时同步。

### 3. 适配器保护与实时读回
- **Hamlib 禁用默认缓存**：除非用户显式配置 `backendConfig.cache_timeout`，Hamlib 连接初始化时默认设置 `cache_timeout = '0'`，保证 Split 与拨盘读回查询真实设备。
- **FT-891 保护**：`ft891_set_mode` 会复制 VFO-A 到 VFO-B 且无 `get_vfo`。`HamlibRuntime` 在同一串行队列任务内完成写后读回；模式已匹配时跳过冗余写模式；当 Split 处于开启状态且需要改模式时拒绝破坏独立 TX 拨盘，保留已完成调频并报告 `modeConfirmed: false`。
- **不隐式同步 Split TX 模式**：普通 `performModeWrite` 不再私自调用 `setSplitMode`，保持 RX 调频与独立 TX VFO 的边界清晰。
- **Fake It 原子写与读回**：虚拟频差通过 `writeAndReadDial` 在连接串行队列内完成偏移写入/恢复与实时读回；`canPlanTxDialOffset()` 在 Split 开启、调频中或拨盘未确认时禁用虚拟频差；写入结果不确定时不启动 PTT，且保留恢复目标直到确认恢复或会话结束。详见[虚拟频差不变量](virtual-frequency-decode-history.md)。

### 4. 会话级内存 Split 协调（非阻断）
- **为什么不做阻断式发射审批**：用户操作电台的意图是顺畅通联；硬件 Split 在语音 / CW / RTTY 中属于正常功能，在数字模式下引入“发射拦截 + 人工审批弹窗”会显著增加干扰，因此不设立 `TxReadiness` 阻断门禁。
- **由 `ModeSplitCoordinator` 统一拥有会话级 Split 生命周期**：
  - **内存快照（绑定 `connectionGeneration`）**：离开语音 / CW / RTTY 前读取并记录当前 `{ enabled, txFrequency }`；切回该模式且已完成频率/模式恢复后自动还原。电台断连、切换 Profile 或连接代次变更时自动清空，不落盘，避免跨会话误开旧 Split。
  - **数字模式自动回归同频**：启动恢复至数字模式、切入数字模式（先于数字模式写入，兼容 FT-891 模式写保护）、数字模式调频、以及数字模式下能力轮询观察到 `split_enabled = true` 时，自动调用 `setSplitEnabled(false)`；若正在 PTT 发射，则延后至发射结束执行；若电台 Split 只读或拒绝写入，单次尝试后停止重复刷队列。
  - **前端内联兜底呈现**：正常同频时不占空间；仅在数字模式下仍观测到 Split 开启时，于 `RadioControl` 频率行下方通过 `RadioSplitStatusRow` 中性展示当前 `TX` 频率（跨波段使用高对比度 `text-warning-soft-foreground` / `dark:text-warning` 轻微提示），并在具备 `RadioControl` 权限且能力可写时提供「恢复同频」按钮。

## 关联文档
- [服务端启动与状态发布](../architecture/server-startup.md)
- [无硬件站点与设备回归边界](../architecture/station-testing.md)
- [虚拟频差与解码历史不变量](virtual-frequency-decode-history.md)
