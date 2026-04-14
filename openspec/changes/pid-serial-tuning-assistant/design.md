## Context

当前仓库没有现有应用代码，因此本次设计以新建桌面调试工具为前提。变更目标来自 proposal：把串口反馈解析、实时双曲线展示和 PID 在线调参合并到同一应用中，并确保“编辑草稿”和“正式下发”严格分离。

约束条件：
- 目标环境优先为 Windows 上位机串口调试场景。
- 串口反馈是连续字节流，不保证天然消息边界。
- 下位机反馈协议和 PID 下发协议固定，但当前未在仓库中给出精确定义。
- 实时图表必须在连续数据流下保持稳定，而不是每次刷新都全量重绘历史数据。

## Goals / Non-Goals

**Goals:**
- 建立适合桌面调试器的分层架构，解耦串口接入、协议解析、UI 展示和参数下发。
- 确保 target 和 actual 的解析不会因粘包、残帧或异常帧错位。
- 为实时曲线提供滚动缓冲与固定刷新节奏，支持低延迟观察。
- 把 PID 草稿值与已生效值明确建模，并定义发送状态机。
- 为后续实现提供清晰的模块边界、数据流和任务切分。

**Non-Goals:**
- 不定义自动整定算法、控制策略评估或参数推荐。
- 不覆盖多设备并行连接或远程联网协作。
- 不实现长期历史存储、导出、波形回放或参数预设管理。
- 不在本次设计中锁定具体协议字段值；仅约束解析器和发送器接口。

## Proposal Alignment

### High-Level UI Prototype

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ PID 调试助手                                               串口: 已连接 COM3 │
├──────────────────────────────────────────────────────────────────────────────┤
│ [连接管理]   [实时曲线]   [PID 编辑]   [发送反馈]                             │
│                                                                              │
│ 连接管理        实时曲线                                PID 编辑              │
│ ┌──────────┐   ┌──────────────────────────────┐       ┌──────────────────┐   │
│ │端口/波特率│   │target / actual rolling lines │       │P / I / D inputs   │   │
│ │打开/关闭  │   │最新采样时间 / 解析异常计数    │       │sliders / draft    │   │
│ │重连/状态  │   └──────────────────────────────┘       │applied / modify   │   │
│ └──────────┘                                           └──────────────────┘   │
└──────────────────────────────────────────────────────────────────────────────┘
```

### User Interaction Flow

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as 前端界面
    participant BE as 本地串口服务
    participant DB as 本地配置存储

    U->>FE: 打开应用并选择串口
    FE->>DB: 读取最近使用的连接参数和 PID 值
    DB-->>FE: 返回本地配置
    FE->>BE: 打开串口，启动数据监听
    BE-->>FE: 连续推送已解析样本
    U->>FE: 修改 PID 草稿值
    FE->>FE: 更新 draftPid，不写串口
    U->>FE: 点击“修改参数”
    FE->>BE: 发送协议化写入命令
    BE-->>FE: 返回 ACK / 写入成功 / 失败 / 超时
    FE->>DB: 保存最近成功应用的参数
```

### Planned Code Change Table

| 文件路径 | 变更类型 | 变更说明 | 影响模块 |
|---------|---------|---------|---------|
| `package.json` | 新增 | 引入桌面运行时、串口、图表和测试依赖 | 构建系统 |
| `src/main/app-shell.ts` | 新增 | 应用启动和桌面窗口装配 | 运行入口 |
| `src/main/serial-service.ts` | 新增 | 串口枚举、连接、收发和断连管理 | 串口接入 |
| `src/main/protocol-parser.ts` | 新增 | 字节流分帧、字段提取、异常过滤 | 协议解析 |
| `src/main/pid-command.ts` | 新增 | PID 草稿值到串口命令格式的转换 | 参数下发 |
| `src/renderer/App.tsx` | 新增 | 页面编排与全局会话状态绑定 | UI 容器 |
| `src/renderer/components/ConnectionPanel.tsx` | 新增 | 端口选择、连接按钮和状态反馈 | 连接 UI |
| `src/renderer/components/RealtimeChart.tsx` | 新增 | 双曲线与最新采样摘要展示 | 图表 UI |
| `src/renderer/components/PidEditor.tsx` | 新增 | 初始值输入、滑杆微调、草稿/已生效值展示 | 参数 UI |
| `src/renderer/state/session-store.ts` | 新增 | 会话级状态和事件协调 | 状态管理 |
| `tests/*.spec.ts` | 新增 | 协议解析、命令格式化和状态机验证 | 测试 |

## Decisions

### Decision 1: 采用桌面应用架构，串口能力放在本地桥接层

选择桌面应用而不是纯浏览器应用。串口枚举、连接状态和稳定写入属于设备接入能力，放在本地桥接层更符合该工具的工作环境。

备选方案：
- 纯浏览器 + Web Serial：原型成本低，但浏览器兼容性和权限模型更受限。
- Tauri + 非标准串口插件：包体更小，但当前仓库为空且方案探索成本更高。

结论：优先采用桌面壳 + 本地串口服务 + 前端 UI 的结构。

### Decision 2: 解析器采用“字节流缓冲 + 明确分帧 + 校验后提取”的流水线

不能把串口 `data` 事件直接等价为一帧。解析器需要有独立缓冲区，在缓冲区中按帧头/帧尾、固定长度或校验规则寻找合法边界，再提取 target 和 actual。

备选方案：
- 逐行文本解析：仅适合协议天然以换行结尾的情况，泛化能力弱。
- 事件到达即直接 split：在残帧和粘包情况下容易错位。

结论：解析器独立于 UI，输出标准化样本对象和解析异常事件。

### Decision 3: 图表刷新采用“接收高频、渲染低频”的双节奏策略

串口样本可以高频到达，但 UI 不需要每来一帧就重绘。设计上分离两个节奏：
- 接收层：持续接收并进入滚动缓冲区
- 渲染层：按固定频率读取最近窗口并刷新图表

备选方案：
- 到一帧重绘一帧：简单，但在高频流下会增加抖动和 CPU 消耗。

结论：维护固定大小缓冲区，只展示最近时间窗口或最近 N 点。

### Decision 4: PID 参数模型区分 `draftPid` 和 `appliedPid`

滑杆和输入框只编辑 `draftPid`；只有发送成功后才更新 `appliedPid`。这是防止“拖滑杆即误写设备”的关键边界。

备选方案：
- 单一 PID 状态：实现简单，但会混淆正在编辑的值和设备实际值。

结论：所有 UI 和发送状态都围绕这两个值展开。

### Decision 5: 参数发送采用显式状态机

建议状态机至少包含：
- `idle`
- `sending`
- `success`
- `failed`

若协议支持 ACK，再细分 `awaiting-ack`。若协议不支持 ACK，则“成功”仅代表本地写入成功。

备选方案：
- 仅使用 toast 提示，不建模发送状态：无法支撑重试、禁用按钮和 applied 值更新时机。

结论：发送状态机是参数编辑区和串口服务之间的契约。

## Detailed Component Architecture

```text
Application
├── Main Process / Native Bridge
│   ├── SerialPortManager
│   │   ├── PortEnumerator
│   │   ├── PortConnection
│   │   └── ReconnectController
│   ├── FeedbackParser
│   │   ├── FrameBuffer
│   │   ├── FrameValidator
│   │   └── SampleEmitter
│   ├── PidCommandFormatter
│   └── SettingsRepository
├── Renderer
│   ├── SessionStore
│   │   ├── connectionState
│   │   ├── streamState
│   │   ├── draftPid
│   │   ├── appliedPid
│   │   └── sendState
│   ├── ConnectionPanel
│   ├── RealtimeChart
│   ├── PidEditor
│   └── StatusBanner
└── Tests
    ├── parser tests
    ├── formatter tests
    └── state machine tests
```

## Data Flow

```mermaid
flowchart TD
    A[用户打开串口] --> B[SerialPortManager 建立连接]
    B --> C[接收原始字节流]
    C --> D[FrameBuffer 聚合数据]
    D --> E{帧是否合法}
    E -->|否| F[记录解析异常]
    E -->|是| G[提取 target / actual / timestamp]
    G --> H[写入滚动缓冲区]
    H --> I[SessionStore 更新 streamState]
    I --> J[RealtimeChart 固定频率刷新]
    A --> K[用户编辑 draftPid]
    K --> L[PidEditor 更新草稿值]
    L --> M[用户点击修改参数]
    M --> N[PidCommandFormatter 生成串口命令]
    N --> O[SerialPortManager 写串口]
    O --> P{ACK/写入成功?}
    P -->|是| Q[更新 appliedPid 和 success 状态]
    P -->|否| R[保留 draftPid 并显示 failed]
```

## API Call Sequence

```mermaid
sequenceDiagram
    participant Client as Renderer UI
    participant API as Session Store / IPC Layer
    participant Service as Serial Service
    participant DB as Local Settings Repository

    Client->>API: requestOpenPort(portConfig)
    API->>Service: open(portConfig)
    Service-->>API: connected / failed
    API-->>Client: 更新连接状态

    Service-->>API: parsedSample(sample)
    API-->>Client: 更新滚动数据窗口

    Client->>API: submitPid(draftPid)
    API->>Service: writePid(format(draftPid))
    Service->>DB: saveLastAttempt / lastSuccess
    DB-->>Service: ok
    Service-->>API: sendResult(success | failed | timeout)
    API-->>Client: 更新 appliedPid / sendState
```

## Risks / Trade-offs

- [协议细节未锁定] -> 在 specs 中把解析和发送接口定义为“按固定协议”而不写死字段值，实现前需要补齐样机协议样本。
- [无 ACK 时成功语义弱] -> 明确区分“本地写入成功”和“设备确认成功”，避免 UI 误导。
- [高频数据导致 UI 抖动] -> 采用滚动缓冲和固定渲染节奏，限制图表窗口大小。
- [串口断连后状态不一致] -> 断连时立即将连接状态设为不可写，阻止新的 PID 下发。
- [空仓启动实现面较宽] -> 先实现串口、解析、图表和参数发送的最小闭环，再考虑录制和预设。

## Migration Plan

1. 初始化桌面应用骨架和基础依赖。
2. 实现串口桥接层与连接状态事件。
3. 实现反馈解析器，并用录制样本验证分帧和字段提取。
4. 建立前端会话状态与实时图表视图。
5. 建立 PID 草稿/已生效模型和参数发送状态机。
6. 接入实际设备联调，验证 ACK、异常帧和断连行为。

回滚策略：
- 若实时图表或参数下发不稳定，可临时禁用发送入口，仅保留观测模式。
- 若协议不稳定，可回退到原始串口日志模式，用于定位帧格式问题。

## Open Questions

- 反馈帧是文本协议还是二进制定长协议？
- target 与 actual 的字段偏移、字节序、单位和量纲是什么？
- PID 下发命令是否有 ACK/NAK，超时时间是多少？
- 是否需要显示误差曲线、稳态误差或超调指标，还是仅保留双曲线？
- 第一期是否只面向单串口、单控制环？
