# PID Helper 串口混合二进制协议

[English](protocol.en.md) | **简体中文**

[英文总览](../README.md) · [中文总览](../README.zh-CN.md) · [文档索引](README.md)

## 1. 范围

本文档描述当前 `PID Helper` 代码实际使用的串口协议。

当前协议已经切换为：

- 小端二进制数值字节流
- 下位机上报采样与 ACK 继续使用帧尾 `00 00 80 7f`
- 上位机下发控制命令改为固定帧头 + 校验的定长命令帧
- ACK 继续使用二进制浮点帧
- 采样反馈帧为 `1 * uint32 + 7 * float32`
- 图片前导帧按 `JustFloat / FireWater` 风格兼容接收

说明：

- 当前软件的发送和接收都已按本文档实现
- 图片前导帧与图片数据目前只做“识别并跳过”，用于避免破坏后续采样流同步
- 当前 PID Helper 没有图片显示 UI
- 下文中 PID 三个系数统一写作 `Kp / Ki / Kd`；代码内部字段名仍是 `p / i / d`

## 2. 基础约定

### 2.1 字节序

- 采样帧 `timestamp_ms` 为 `uint32 little-endian`
- 采样帧其余 7 个字段均为 `float32 little-endian`
- ACK 帧所有字段均为 `float32 little-endian`
- 控制命令帧 `cmd / seq / checksum / header` 为原始字节，3 个参数为 `float32 little-endian`
- 所有图片前导帧元数据均按 `int32/uint32 little-endian` 解释

### 2.2 上行帧尾

下位机上报采样帧与 ACK 帧统一使用 4 字节帧尾：

```text
00 00 80 7f
```

这 4 个字节在小端下等价于：

```text
0x7F800000
```

也就是 `float +Inf` 的位模式。

### 2.3 上下行业务帧结构

普通业务帧结构按业务类型区分：

```text
uplink telemetry: <uint32 timestamp_ms> + 7 * <float32> + 00 00 80 7f
uplink ack:       4 * <float32> + 00 00 80 7f
downlink command: AA 55 + <cmd:u8> + <seq:u8> + 3 * <float32> + <sum:u8>
```

上位机用长度区分 ACK 和采样帧：ACK payload 是 16 字节（4 个 float），采样 payload 是 32 字节。

### 2.4 图片前导帧结构

图片前导帧兼容如下结构：

```c
int preFrame[7] = {
    IMG_ID,
    IMG_SIZE,
    IMG_WIDTH,
    IMG_HEIGHT,
    IMG_FORMAT,
    0x7F800000,
    0x7F800000
};
```

其中最后两个 `0x7F800000` 用来标记“这是图片前导帧，不是普通采样帧”。

当前软件行为：

- 会识别图片前导帧
- 会根据 `IMG_SIZE` 跳过后续图片原始字节
- 不会把图片字节误当成采样帧
- 不会在界面里显示图片

## 3. 接收协议

## 3.1 采样帧

当前接收侧只支持固定 8 字段采样帧。

### 固定 8 字段采样

```text
[timestamp_ms, actual, target, input, error, kp, ki, kd] + tail
```

字段映射：

| 通道索引 | 含义 | 线格式 |
| --- | --- | --- |
| `fdata[0]` | `sampleTimestampMs` | `uint32 little-endian` |
| `fdata[1]` | `actual` | `float32 little-endian` |
| `fdata[2]` | `target` | `float32 little-endian` |
| `fdata[3]` | `input` | `float32 little-endian` |
| `fdata[4]` | `error` | `float32 little-endian` |
| `fdata[5]` | `reportedPid.p` (`Kp`) | `float32 little-endian` |
| `fdata[6]` | `reportedPid.i` (`Ki`) | `float32 little-endian` |
| `fdata[7]` | `reportedPid.d` (`Kd`) | `float32 little-endian` |

规则：

- 采样帧 payload 必须严格为 `1 * uint32 + 7 * float32 = 32` 字节
- 解析后的浮点字段经 `normalizeFloatValue` 归一化：先按 float32 舍入，再保留 7 位有效数字。这不是固定 3 位小数
- 日志和部分界面文案会用 `toFixed(3)` 显示，不改写采样帧里的 float32
- 若 payload 不是这 32 字节，当前版本会把该帧视为异常帧并丢弃

## 3.2 ACK 帧

ACK 帧也改为二进制浮点数组形式。

结构固定为 4 个 float：

```text
[commandId, statusCode, value, seq] + tail
```

字段说明：

| 通道索引 | 含义 |
| --- | --- |
| `fdata[0]` | 命令 ID |
| `fdata[1]` | 状态码，`1=成功`，`0=失败` |
| `fdata[2]` | 附加值 |
| `fdata[3]` | 命令序号回显 `seq` |

当前命令 ID 定义：

| commandId | 命令 |
| --- | --- |
| `1` | `PID` |
| `2` | `MODE` |
| `3` | `OUT` |
| `4` | `SP` |
| `5` | `APPMODE` |

当前 `value` 约定：

- `PID` ACK：`0`
- `MODE` ACK：`1=open`，`0=closed`
- `OUT` ACK：返回当前实际应用输出值
- `SP` ACK：返回当前实际应用目标值
- `APPMODE` ACK：`1=position-loop`，`0=speed-loop`

说明：

- 当前版本通过“ACK 固定 4 字段、反馈固定 8 字段”来区分 ACK 与采样帧
- 当前上位机一次只允许等待一条 ACK
- 当前上位机会同时校验 `commandId + seq`
- ACK 超时时间固定为 `1500ms`
- 若收到 `statusCode=0`，上位机会判定该命令失败

## 3.3 图片前导帧

图片前导帧结构：

```text
[IMG_ID, IMG_SIZE, IMG_WIDTH, IMG_HEIGHT, IMG_FORMAT, 0x7F800000, 0x7F800000]
```

当前软件会：

1. 识别双尾标记图片前导帧
2. 读取 `IMG_SIZE`
3. 跳过随后 `IMG_SIZE` 字节图像原始数据
4. 然后继续寻找后续采样帧

## 4. 发送协议

当前上位机发送命令改为固定长度控制帧。

## 4.1 命令帧结构

命令帧固定为 17 字节：

```text
AA 55 cmd seq arg0 arg1 arg2 sum
```

字段说明：

| 字段 | 长度 | 含义 |
| --- | --- | --- |
| `AA 55` | `2 bytes` | 命令帧头 |
| `cmd` | `1 byte` | 命令 ID |
| `seq` | `1 byte` | 上位机命令序号，范围 `0~255` 循环 |
| `arg0` | `4 bytes` | 参数 0，`float32 little-endian` |
| `arg1` | `4 bytes` | 参数 1，`float32 little-endian` |
| `arg2` | `4 bytes` | 参数 2，`float32 little-endian` |
| `sum` | `1 byte` | 前 16 字节逐字节累加和低 8 位 |

当前 `cmd` 定义：

| cmd | 命令 |
| --- | --- |
| `1` | `PID` |
| `2` | `MODE` |
| `3` | `OUT` |
| `4` | `SP` |
| `5` | `APPMODE` |

校验规则：

- 从帧头 `AA` 开始，到 `arg2` 结束，共前 `16` 字节逐字节相加
- 结果与 `0xFF` 按位与
- 得到的 `1` 字节结果写入 `sum`

## 4.2 PID 参数下发

结构：

```text
AA 55 01 seq kp ki kd sum
```

说明：

- `kp / ki / kd` 直接按 `float32 little-endian` 下发
- 当前版本不再主动量化到固定 3 位小数

## 4.3 控制模式切换

结构：

```text
AA 55 02 seq mode 0.0 0.0 sum
```

其中：

- `mode = 1.0f` 表示 `open`
- `mode = 0.0f` 表示 `closed`

## 4.4 开环固定输出

结构：

```text
AA 55 03 seq output 0.0 0.0 sum
```

说明：

- 上位机会先把 `output` 限幅到 `0.000 ~ 1.000`
- 然后按 `float32 little-endian` 直接下发

## 4.5 闭环目标值下发

结构：

```text
AA 55 04 seq setpoint 0.0 0.0 sum
```

说明：

- `setpoint` 直接按 `float32 little-endian` 下发
- 位置环模式下 `setpoint` 表示角度，合法范围为 `-180.0 ~ 180.0`

## 4.6 应用背景切换

结构：

```text
AA 55 05 seq appmode 0.0 0.0 sum
```

其中：

- `appmode = 0.0f` 表示速度环 PID 调节模式
- `appmode = 1.0f` 表示位置环 PID 调节模式

说明：

- 该命令只描述当前调参背景，不等同于 `MODE(open/closed)`
- 下位机收到后应在运行时切换当前被调节的 PID 对象
- 上位机会等待 `APPMODE` ACK；连接后也会主动同步当前本地应用背景

## 5. 软件功能与通信实现

| 软件功能 | 串口实现 |
| --- | --- |
| 实时图表 | 接收固定 8 字段采样帧 |
| 数据流详情 | 直接展示真实二进制 TX/RX 原始分片 |
| 修改 PID | 发送 `AA 55 01 seq kp ki kd sum`，等待 `PID` ACK |
| 进入开环 | 发送 `AA 55 02 seq 1.0 0.0 0.0 sum`，等待 `MODE` ACK |
| 恢复闭环 | 发送 `AA 55 02 seq 0.0 0.0 0.0 sum`，等待 `MODE` ACK |
| 固定输出 | 发送 `AA 55 03 seq output 0.0 0.0 sum`，等待 `OUT` ACK |
| 目标值下发 | 发送 `AA 55 04 seq setpoint 0.0 0.0 sum`，等待 `SP` ACK |
| 应用背景切换 | 发送 `AA 55 05 seq appmode 0.0 0.0 sum`，等待 `APPMODE` ACK |
| 一键自动辨识（仅速度环） | 本地编排多轮 `MODE(closed) + SP + PID`，最后下发推荐 PID，并恢复闭环与目标 SP |
| 阶跃响应测试 | 先 `MODE(closed)` 并写入当前 PID，再按中心 SP 与四段路径下发 `SP` |
| 闭环自动优化 | 本地编排多轮 `PID + SP`，候选可先做快速预筛 |

## 6. 自动辨识时序

当前界面里的“一键自动辨识”只在速度环 PID 调节模式下可用。位置环模式会隐藏该面板。若仍调用辨识流程，会话会直接失败，并提示改用阶跃响应测试或闭环自动优化。

速度环每一次试探的串口顺序是：

1. 发 `MODE(closed)`
2. 发 `SP(目标速度)`
3. 等待约 `900ms`
4. 发 `PID(kp, ki, kd)`
5. 读取采样帧，按该阶段的固定时长观测
6. 按 `P -> I -> D` 重复上述试探
7. 成功时发最终推荐 `PID`。搜索中途失败，或这次下发没有 ACK 时，改回辨识前的 PID
8. 无论成败，再发 `MODE(closed)` 和这次辨识使用的目标 `SP`

`P` 阶段临时使用 `I=0, D=0`。`I` 阶段固定已选 `P`，并保持 `D=0`。`D` 阶段固定已选 `P/I`。速度目标的绝对值需要至少 `0.5`。界面上的采样时长默认 `3s`，可调范围 `1.5s ~ 30s`；它是每个阶段单次观测的参考上限，实际还会被夹到：

- `P`：`1.8s ~ 3.2s`，取参考时长的 `55%`
- `I`：`2.4s ~ 4.2s`，取参考时长的 `75%`
- `D`：`2.0s ~ 3.6s`，取参考时长的 `65%`

`src/shared/pid-identification.ts` 里仍有开环阶跃估算 `estimatePidFromStepResponse`。它根据过程增益 `K`、滞后 `L` 和时间常数 `T` 计算 PID 初值。当前 `runAutoIdentification` 不会调用它：位置环在进入该路径前返回，速度环在分阶段流程结束后返回。手动开环仍由“开环输出与模式切换”面板发送 `MODE` / `OUT`。

速度环辨识依赖采样帧中的：

- `actual`
- `target`
- `input`
- `error`
- `timestamp_ms`
- `kp / ki / kd`

## 7. 阶跃响应测试与闭环自动优化

两者都在闭环下进行，主要命令是：

- `PID`：阶跃测试开始时写入当前生效 PID；优化过程中还会写入候选 PID
- `SP`
- `MODE(closed)`：阶跃测试开始时会再确认一次闭环

`OUT` 不属于这两条流程，只用于手动开环固定输出。

两条流程都持续读取采样帧中的：

- `actual`
- `target`
- `input`
- `error`
- `kp / ki / kd`

应用背景选择由独立的 `APPMODE` 命令同步，不改变采样帧结构。

## 8. 解析与异常处理

当前解析器支持：

- 连续字节流
- 半帧缓存
- 图片原始数据跳过
- 前导脏字节丢弃

当前统计项：

- `validFrames`
- `anomalyCount`
- `truncatedFrames`
- `discardedBytes`

说明：

- 图片前导帧 + 图片原始字节在当前统计中也会作为有效接收过程的一部分被消费
- 关闭串口时，如果仍有半帧或未收完的图片数据，会计入 `truncatedFrames`

## 9. 联调建议

下位机最少需要满足：

1. 采样帧严格按 `[timestamp_ms, actual, target, input, error, kp, ki, kd] + tail` 发送
2. 帧尾固定为 `00 00 80 7f`
3. 控制命令帧按 `AA 55 + cmd + seq + 3 * float32 + sum` 解析
4. 命令参数必须按 `float32 little-endian` 读取
5. ACK 帧按 `[commandId, statusCode, value, seq] + tail` 返回
6. 若发送图片前导帧，随后原始图片字节数量必须严格等于 `IMG_SIZE`
7. `APPMODE` 收到后应切换当前 PID 调节背景，并返回对应 ACK

## 10. 参考实现位置

与当前协议直接相关的代码：

- `src/shared/float-protocol.ts`
- `src/shared/control-protocol.ts`
- `src/main/protocol-parser.ts`
- `src/main/pid-command.ts`
- `src/main/control-command.ts`
- `src/main/serial-service.ts`

如果协议再调整，应同步修改实现和本文档。
