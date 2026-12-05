# PID Helper 下位机对接要求

[English](lower-controller-requirements.en.md) | **简体中文**

[英文总览](../README.md) · [中文总览](../README.zh-CN.md) · [文档索引](README.md)

## 1. 目的

本文档给下位机/固件开发者使用，说明当前 `PID Helper` 要求下位机满足的最小收发协议。

当前协议已经不是旧的文本 `STX/ETX + checksum` 协议，而是：

- 小端二进制数值字节流
- 下位机上报采样与 ACK 继续使用帧尾 `00 00 80 7f`
- 上位机下发命令改为固定帧头 + 校验的定长控制帧
- 采样帧固定为 `1 * uint32 + 7 * float32`
- 下文中 PID 三个系数统一写作 `Kp / Ki / Kd`；代码内部字段名仍是 `p / i / d`

详细协议说明见：

- [protocol.md](protocol.md)

## 2. 下位机必须支持的接收命令

命令帧统一结构：

```text
AA 55 cmd seq arg0 arg1 arg2 sum
```

说明：

- `cmd` / `seq` / `sum` 都是单字节
- `arg0 / arg1 / arg2` 都是 `float32 little-endian`
- `sum` 是前 `16` 字节逐字节累加和低 8 位

### 2.1 PID 参数

帧结构：

```text
AA 55 01 seq kp ki kd sum
```

要求：

- 收到后立即切换到新 PID
- `kp / ki / kd` 直接按 `float32 little-endian` 读取
- 返回 `ACK(PID)`

### 2.2 控制模式

帧结构：

```text
AA 55 02 seq mode 0.0 0.0 sum
```

其中：

- `mode=1.0f`：开环
- `mode=0.0f`：闭环

要求：

- 收到后真正切换控制模式
- 返回 `ACK(MODE)`

### 2.3 开环输出

帧结构：

```text
AA 55 03 seq output 0.0 0.0 sum
```

要求：

- 仅在开环模式下执行
- 建议再次限幅到安全范围
- `output` 按 `float32 little-endian` 读取
- 返回 `ACK(OUT)`

### 2.4 闭环目标值

帧结构：

```text
AA 55 04 seq setpoint 0.0 0.0 sum
```

要求：

- 仅在闭环模式下执行
- 收到后立即切换目标值
- `setpoint` 按 `float32 little-endian` 读取
- 位置环模式下 `setpoint` 表示角度，合法范围为 `-180.0 ~ 180.0`
- 返回 `ACK(SP)`

### 2.5 应用背景

帧结构：

```text
AA 55 05 seq appmode 0.0 0.0 sum
```

其中：

- `appmode=0.0f`：速度环 PID 调节模式
- `appmode=1.0f`：位置环 PID 调节模式

要求：

- 收到后切换当前被调节的 PID 对象
- 该命令只表示调参背景，不等同于开环/闭环 `MODE`
- 返回 `ACK(APPMODE)`

## 3. 下位机必须返回的 ACK

ACK 帧结构：

```text
[commandId, statusCode, value, seq] + tail
```

其中：

- `commandId` 表示当前 ACK 对应的命令
- `statusCode=1` 表示成功
- `statusCode=0` 表示失败
- `value` 表示附加返回值
- `seq` 必须回显上位机命令里的序号

命令 ID：

- `1` => PID
- `2` => MODE
- `3` => OUT
- `4` => SP
- `5` => APPMODE

建议：

- 在命令真正生效后再返回 ACK
- 保持 ACK 固定为 4 字段，这样上位机能和固定 8 字段采样帧稳定区分
- 最好在 `200ms` 内返回
- 最晚不要超过上位机 `1500ms` 超时

## 4. 下位机必须持续发送的采样帧

当前上位机只支持固定 8 字段采样布局：

```text
[timestamp_ms, actual, target, input, error, kp, ki, kd] + tail
```

要求：

- `timestamp_ms` 必须按 `uint32 little-endian` 发送
- `actual / target / input / error / kp / ki / kd` 必须按 `float32 little-endian` 发送
- 采样帧 payload 必须严格为 `1 * uint32 + 7 * float32 = 32` 字节
- `timestamp_ms` 为设备侧采样时间戳
- `kp / ki / kd` 必须是当前真实生效值

## 5. 图片前导帧

若下位机要发图片，可发送：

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

然后紧跟 `IMG_SIZE` 字节图片数据。

当前上位机行为：

- 能识别
- 能跳过
- 不显示图片

## 6. 当前各软件功能依赖关系

| 功能 | 下位机必须提供 |
| --- | --- |
| 实时图表 | 持续采样帧 |
| PID 修改 | PID 命令 + PID ACK |
| 进入开环 | MODE(open) + MODE ACK |
| 固定输出 | OUT 命令 + OUT ACK |
| 恢复闭环 | MODE(closed) + MODE ACK |
| 目标值设置 | SP 命令 + SP ACK |
| 应用背景切换 | APPMODE 命令 + APPMODE ACK |
| 速度环一键自动辨识 | `MODE(closed)` / `SP` / `PID` + 连续采样。位置环当前不跑自动辨识 |
| 阶跃响应测试 | PID / SP + 连续采样 |
| 闭环自动优化 | PID / SP + 连续采样 |

## 7. 联调检查清单

1. 下位机能稳定发送固定 8 字段采样帧
2. 上位机能正确显示 `actual / target / input / error`
3. 发送 PID 后，下位机能返回正确 ACK
4. 发送 MODE 后，下位机能返回正确 ACK
5. 发送 OUT 后，下位机能返回正确 ACK
6. 发送 SP 后，下位机能返回正确 ACK
7. 发送 APPMODE 后，下位机能返回正确 ACK，并切换当前 PID 调节背景
8. 开环下 `actual` 能随 `OUT` 变化
9. 闭环下 `target` 能随 `SP` 变化
10. 反馈里的 `kp / ki / kd` 必须是真实生效值
