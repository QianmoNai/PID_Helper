# PID Helper 串口协议文档

## 1. 范围

本文档描述当前 `PID Helper` 桌面调试工具中已经实现的串口收发协议，覆盖：

- 反馈帧接收格式
- PID 参数下发格式
- ACK 确认格式
- 校验和算法
- 解析异常与超时语义

本文档基于当前代码实现整理，若后续协议演进，应同步更新实现与本文档。

## 2. 传输约定

- 编码：`UTF-8`
- 传输介质：串口字节流
- 分帧方式：起始标记 + 文本 payload + 校验和 + 结束标记

单帧结构如下：

```text
STX payload|checksum ETX
```

对应字节说明：

- `STX`：帧起始标记，固定为 `0x02`
- `payload`：ASCII/UTF-8 文本内容
- `|`：payload 与 checksum 的分隔符
- `checksum`：2 位大写十六进制校验值
- `ETX`：帧结束标记，固定为 `0x03`

## 3. 校验和算法

校验和计算规则：

1. 遍历 `payload` 的每一个字符
2. 取字符编码值并累加
3. 每次累加后与 `0xFF` 做按位与
4. 最终结果转为 2 位大写十六进制字符串

伪代码：

```text
total = 0
for ch in payload:
    total = (total + ord(ch)) & 0xFF
checksum = HEX(total).upper().padStart(2, "0")
```

示例：

```text
payload  = ACK;PID
checksum = DD
完整帧   = 0x02 ACK;PID|DD 0x03
```

## 4. 接收协议

### 4.1 反馈帧

反馈帧 payload 格式：

```text
<timestamp_ms>,<nowpoint>,<setpoint>,<input>,<error>,<p>,<i>,<d>
```

字段定义：

- `timestamp_ms`：下位机采样时间戳，使用设备侧单调递增毫秒值
- `nowpoint`：当前值，应用映射为图表 `actual`
- `setpoint`：目标值，应用映射为图表 `target`
- `input`：控制输入
- `error`：控制误差
- `p`：设备当前 PID 参数中的比例值
- `i`：设备当前 PID 参数中的积分值
- `d`：设备当前 PID 参数中的微分值

示例：

```text
12340,29.125,30.000,0.250,0.875,1.200,0.350,0.080
```

完整帧示例：

```text
0x02 12340,29.125,30.000,0.250,0.875,1.200,0.350,0.080|AA 0x03
```

说明：

- `AA` 仅为示意，真实值以实际校验和计算结果为准
- 8 个字段均按 `Number(...)` 解析，必须为合法数值
- `timestamp_ms` 不要求是真实世界时钟，但必须能在设备侧单调递增
- 当前界面会将 `nowpoint`、`setpoint`、`input`、`error` 显示到实时图表中

### 4.2 ACK 帧

ACK 帧 payload 格式：

```text
ACK;<command>
```

当前实现中用于 PID 下发确认的 ACK 为：

```text
ACK;PID
```

完整帧示例：

```text
0x02 ACK;PID|DD 0x03
```

## 5. 发送协议

PID 参数下发 payload 格式：

```text
P=<p>;I=<i>;D=<d>
```

字段定义：

- `P`：比例项
- `I`：积分项
- `D`：微分项

数值格式规则：

- 固定保留 3 位小数
- 由应用侧格式化后发送

示例 payload：

```text
P=1.200;I=0.350;D=0.080
```

完整帧示例：

```text
0x02 P=1.200;I=0.350;D=0.080|CS 0x03
```

说明：

- `CS` 为该 payload 对应的真实校验和
- 用户仅在点击“修改参数”后才会发送该命令

### 5.1 开环准备命令

为后续自动 PID 初值辨识做准备，当前应用新增两类基础控制命令：

#### 切换控制模式

```text
MODE;OPEN
MODE;CLOSED
```

- `MODE;OPEN`：切到开环模式
- `MODE;CLOSED`：恢复闭环模式

对应 ACK：

```text
ACK;OPEN
ACK;CLOSED
```

#### 设置固定输出

```text
OUT=<value>
```

- `value` 范围约定为 `0.000 ~ 1.000`
- 当前界面建议用较小值逐步试探，例如 `0.100 ~ 0.350`

对应 ACK：

```text
ACK;OUT
```

## 6. 收发时序

典型交互过程如下：

1. 上位机发送 PID 命令帧
2. 设备接收并处理
3. 设备返回 `ACK;PID` 确认帧
4. 上位机将本次草稿值标记为“已生效”

若未收到 ACK，则本次发送视为失败。

## 7. 超时与成功语义

当前实现的发送确认规则：

- 发送后等待 `ACK;PID`
- 等待超时时间：`1500ms`
- 收到 ACK：本次发送成功
- 未收到 ACK：判定为超时失败
- 串口未连接：直接失败，不发包
- 写串口异常：直接失败，保留草稿值

## 8. 解析与异常处理

解析器工作方式：

- 支持连续字节流输入
- 支持粘包
- 支持残帧缓存
- 支持前导噪声丢弃
- 支持 checksum 校验失败统计

异常处理规则：

- 未找到 `STX` 的无效字节会被丢弃，并计入异常统计
- 找到 `STX` 但未找到 `ETX` 的数据会暂存为残帧
- 主动 flush 时，未完成帧会计入 `truncatedFrames`
- checksum 不匹配的帧不会产出 sample
- payload 不符合 `FB` 或 `ACK` 格式的帧不会产出有效结果

当前统计项：

- `validFrames`：合法帧数量
- `anomalyCount`：异常帧或异常输入数量
- `truncatedFrames`：残帧数量
- `discardedBytes`：被丢弃的无效字节数

## 9. Mock 联调说明

内置 `Mock Replay Device` 会模拟两类行为：

- 周期性发送反馈帧 `timestamp_ms,nowpoint,setpoint,input,error,p,i,d`
- 接收到 PID 写入后，约 `220ms` 返回 `ACK;PID`

该 Mock 仅用于联调界面和协议流程，不代表真实设备的时延、抖动或异常分布。

## 10. 兼容性要求

若下位机要与当前应用直接联调，至少需要满足：

- 使用 `0x02` / `0x03` 作为帧边界
- 使用 `payload|checksum` 结构
- 校验和算法与本文一致
- 反馈帧 payload 按 `timestamp_ms,nowpoint,setpoint,input,error,p,i,d` 顺序传输
- PID ACK 使用 `ACK;PID`

若任一项不一致，需要同步调整以下实现文件：

- `src/main/protocol-frame.ts`
- `src/main/protocol-parser.ts`
- `src/main/pid-command.ts`

## 11. 示例报文

### 11.1 反馈报文

```text
02 31 32 33 34 30 2C 32 39 2E 31 32 35 2C 33 30 2E 30 30 30 2C 30 2E 32 35 30 2C 30 2E 38 37 35 2C 31 2E 32 30 30 2C 30 2E 33 35 30 2C 30 2E 30 38 30 7C AA 03
```

含义：

```text
0x02 12340,29.125,30.000,0.250,0.875,1.200,0.350,0.080|AA 0x03
```

### 11.2 ACK 报文

```text
02 41 43 4B 3B 50 49 44 7C DD 03
```

含义：

```text
0x02 ACK;PID|DD 0x03
```

### 11.3 PID 下发报文

```text
0x02 P=1.200;I=0.350;D=0.080|CS 0x03
```

其中：

- `CS` 需按实际 payload 计算
- 应用发送前会自动完成格式化和封包
