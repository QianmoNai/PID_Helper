# PID Helper mixed binary serial protocol

**English** | [简体中文](protocol.md)

[English overview](../README.md) · [中文总览](../README.zh-CN.md) · [Doc index](README.md)

## 1. Scope

This document describes the serial protocol the current PID Helper code actually uses.

The live protocol is:

- a little-endian binary numeric stream
- sample frames and ACK frames from the controller, both ending in `00 00 80 7f`
- fixed-length host commands with a header and a checksum
- ACK frames that stay binary floats
- a sample frame of `1 * uint32 + 7 * float32`
- an optional image preamble accepted in the JustFloat / FireWater style

Notes:

- Send and receive in the current app follow this document.
- Image preambles and image bytes are recognized and skipped so they do not break the sample stream. They are not displayed.
- PID Helper has no image UI.
- The three PID terms are written `Kp / Ki / Kd` below. The code fields are still `p / i / d`.

## 2. Conventions

### 2.1 Byte order

- Sample `timestamp_ms` is `uint32` little-endian.
- The other seven sample fields are `float32` little-endian.
- Every ACK field is `float32` little-endian.
- In a command frame, `cmd`, `seq`, the checksum, and the header are raw bytes. The three arguments are `float32` little-endian.
- Image-preamble metadata is interpreted as `int32` / `uint32` little-endian.

### 2.2 Uplink tail

Sample frames and ACK frames share a 4-byte tail:

```text
00 00 80 7f
```

As a little-endian word that is:

```text
0x7F800000
```

That is the bit pattern of `float +Inf`.

### 2.3 Business frames

```text
uplink telemetry: <uint32 timestamp_ms> + 7 * <float32> + 00 00 80 7f
uplink ack:       4 * <float32> + 00 00 80 7f
downlink command: AA 55 + <cmd:u8> + <seq:u8> + 3 * <float32> + <sum:u8>
```

The host tells an ACK from a sample by length: an ACK payload is 16 bytes (4 floats) and a sample payload is 32 bytes.

### 2.4 Image preamble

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

The last two `0x7F800000` words mark an image preamble rather than a sample frame.

Current behavior:

- recognize the preamble
- skip the next `IMG_SIZE` raw image bytes
- do not parse those bytes as samples
- do not show the image

## 3. Receive path

## 3.1 Sample frame

The receiver accepts only the fixed 8-field sample.

```text
[timestamp_ms, actual, target, input, error, kp, ki, kd] + tail
```

| Index | Meaning | On the wire |
| --- | --- | --- |
| `fdata[0]` | `sampleTimestampMs` | `uint32` little-endian |
| `fdata[1]` | `actual` | `float32` little-endian |
| `fdata[2]` | `target` | `float32` little-endian |
| `fdata[3]` | `input` | `float32` little-endian |
| `fdata[4]` | `error` | `float32` little-endian |
| `fdata[5]` | `reportedPid.p` (`Kp`) | `float32` little-endian |
| `fdata[6]` | `reportedPid.i` (`Ki`) | `float32` little-endian |
| `fdata[7]` | `reportedPid.d` (`Kd`) | `float32` little-endian |

Rules:

- The payload is exactly `1 * uint32 + 7 * float32 = 32` bytes.
- Parsed floats pass through `normalizeFloatValue`: round to float32, then keep 7 significant digits. They are not truncated to 3 decimal places.
- Some log lines and labels use `toFixed(3)` for display. That does not rewrite the float32 in the frame.
- Any other payload length is discarded as an anomaly.

## 3.2 ACK frame

An ACK is four floats:

```text
[commandId, statusCode, value, seq] + tail
```

| Index | Meaning |
| --- | --- |
| `fdata[0]` | Command id |
| `fdata[1]` | Status. `1` = success, `0` = failure |
| `fdata[2]` | Extra value |
| `fdata[3]` | Echo of the host `seq` |

| commandId | Command |
| --- | --- |
| `1` | `PID` |
| `2` | `MODE` |
| `3` | `OUT` |
| `4` | `SP` |
| `5` | `APPMODE` |

Current `value` convention:

- `PID` ACK: `0`
- `MODE` ACK: `1` = open, `0` = closed
- `OUT` ACK: the output that was actually applied
- `SP` ACK: the setpoint that was actually applied
- `APPMODE` ACK: `1` = position-loop, `0` = speed-loop

Notes:

- ACK is 4 fields and a sample is 8 fields. That is how the host separates them.
- The host waits for only one ACK at a time.
- The host checks both `commandId` and `seq`.
- The ACK timeout is `1500ms`.
- `statusCode = 0` fails the command.

## 3.3 Image preamble

```text
[IMG_ID, IMG_SIZE, IMG_WIDTH, IMG_HEIGHT, IMG_FORMAT, 0x7F800000, 0x7F800000]
```

The host:

1. recognizes the double-tail preamble
2. reads `IMG_SIZE`
3. skips the next `IMG_SIZE` raw image bytes
4. resumes the search for sample frames

## 4. Transmit path

Host commands are fixed-length control frames.

## 4.1 Command layout

A command is 17 bytes:

```text
AA 55 cmd seq arg0 arg1 arg2 sum
```

| Field | Length | Meaning |
| --- | --- | --- |
| `AA 55` | 2 bytes | Header |
| `cmd` | 1 byte | Command id |
| `seq` | 1 byte | Host sequence, wrapping through `0 ~ 255` |
| `arg0` | 4 bytes | Argument 0, `float32` little-endian |
| `arg1` | 4 bytes | Argument 1, `float32` little-endian |
| `arg2` | 4 bytes | Argument 2, `float32` little-endian |
| `sum` | 1 byte | Low 8 bits of the byte sum of the first 16 bytes |

| cmd | Command |
| --- | --- |
| `1` | `PID` |
| `2` | `MODE` |
| `3` | `OUT` |
| `4` | `SP` |
| `5` | `APPMODE` |

Checksum:

- Add the first 16 bytes, from `AA` through the end of `arg2`.
- Keep the low 8 bits (`& 0xFF`).
- Store that byte in `sum`.

## 4.2 PID

```text
AA 55 01 seq kp ki kd sum
```

`kp / ki / kd` are sent as `float32` little-endian. The host does not quantize them to 3 decimal places before sending.

## 4.3 Control mode

```text
AA 55 02 seq mode 0.0 0.0 sum
```

- `mode = 1.0f` is open loop
- `mode = 0.0f` is closed loop

## 4.4 Open-loop output

```text
AA 55 03 seq output 0.0 0.0 sum
```

The host clamps `output` to `0.000 ~ 1.000`, then sends that float32.

## 4.5 Closed-loop setpoint

```text
AA 55 04 seq setpoint 0.0 0.0 sum
```

`setpoint` is sent as `float32` little-endian. In position-loop mode it is an angle, and the legal range is `-180.0 ~ 180.0`.

## 4.6 Application background

```text
AA 55 05 seq appmode 0.0 0.0 sum
```

- `appmode = 0.0f` is speed-loop PID tuning
- `appmode = 1.0f` is position-loop PID tuning

This command names the tuning background. It is not `MODE` (open / closed). The controller should switch which PID object is being tuned and return an `APPMODE` ACK. After connect, the host also pushes the local background.

## 5. Features and the frames they use

| Feature | On the wire |
| --- | --- |
| Live chart | Fixed 8-field sample frames |
| Data-stream window | Raw binary TX/RX chunks |
| Apply PID | `AA 55 01 seq kp ki kd sum`, wait for a `PID` ACK |
| Enter open loop | `AA 55 02 seq 1.0 0.0 0.0 sum`, wait for a `MODE` ACK |
| Return to closed loop | `AA 55 02 seq 0.0 0.0 0.0 sum`, wait for a `MODE` ACK |
| Fixed output | `AA 55 03 seq output 0.0 0.0 sum`, wait for an `OUT` ACK |
| Setpoint | `AA 55 04 seq setpoint 0.0 0.0 sum`, wait for an `SP` ACK |
| Background | `AA 55 05 seq appmode 0.0 0.0 sum`, wait for an `APPMODE` ACK |
| One-click identification (speed loop only) | Repeated `MODE(closed) + SP + PID`, then the recommended PID, then closed loop and the target SP again |
| Step-response test | `MODE(closed)` and the current PID, then `SP` along the center point and the four-segment path |
| Closed-loop optimization | Repeated `PID + SP`. A candidate can be rejected by a short pre-check |

## 6. Identification sequence

**一键自动辨识** is available only in speed-loop mode. Position-loop mode hides that panel. If the session is invoked anyway, it fails immediately and tells the user to use the step test or closed-loop optimization.

Each speed-loop trial on the wire:

1. `MODE(closed)`
2. `SP(speed setpoint)`
3. wait about `900ms`
4. `PID(kp, ki, kd)`
5. read sample frames for that stage’s fixed window
6. repeat through `P -> I -> D`
7. On success, send the recommended `PID`. If the search throws, or that send gets no ACK, write back the PID from before the run
8. Either way, send `MODE(closed)` and the identification SP again

The `P` stage uses `I = 0` and `D = 0`. The `I` stage keeps the chosen `P` and `D = 0`. The `D` stage keeps the chosen `P` and `I`. The absolute speed setpoint must be at least `0.5`.

The duration field defaults to `3s` and accepts `1.5s ~ 30s`. That number is a reference cap. Each stage clamps it:

- `P`: `1.8s ~ 3.2s`, `55%` of the reference
- `I`: `2.4s ~ 4.2s`, `75%` of the reference
- `D`: `2.0s ~ 3.6s`, `65%` of the reference

`estimatePidFromStepResponse` in `src/shared/pid-identification.ts` is still an open-loop step estimator. It derives a first PID from process gain `K`, dead time `L`, and time constant `T`. `runAutoIdentification` does not call it: position-loop mode returns before that path, and speed-loop mode returns when the staged search finishes. Manual open loop still sends `MODE` / `OUT` from the open-loop panel.

Speed-loop identification reads these sample fields:

- `actual`
- `target`
- `input`
- `error`
- `timestamp_ms`
- `kp / ki / kd`

## 7. Step test and closed-loop optimization

Both run in closed loop. The commands they use are:

- `PID`: the step test writes the current PID once at the start; optimization also writes candidate PIDs
- `SP`
- `MODE(closed)`: the step test confirms closed loop at the start

`OUT` is not part of either flow. It is only the manual open-loop output.

Both flows keep reading:

- `actual`
- `target`
- `input`
- `error`
- `kp / ki / kd`

`APPMODE` is independent and does not change the sample layout.

## 8. Parse and errors

The parser handles:

- a continuous byte stream
- a partial frame held across reads
- skipped raw image bytes
- leading junk dropped until a frame is found

Counters:

- `validFrames`
- `anomalyCount`
- `truncatedFrames`
- `discardedBytes`

Image preambles and their raw bytes are consumed as part of a valid receive. If the port closes on a partial frame or an unfinished image, that remainder counts as `truncatedFrames`.

## 9. Bring-up minimum

1. Sample frames are exactly `[timestamp_ms, actual, target, input, error, kp, ki, kd] + tail`.
2. The tail is `00 00 80 7f`.
3. Commands are parsed as `AA 55 + cmd + seq + 3 * float32 + sum`.
4. Command arguments are `float32` little-endian.
5. ACKs are `[commandId, statusCode, value, seq] + tail`.
6. If an image preamble is sent, the following raw byte count equals `IMG_SIZE`.
7. `APPMODE` switches the PID object being tuned and returns the matching ACK.

## 10. Code

- `src/shared/float-protocol.ts`
- `src/shared/control-protocol.ts`
- `src/main/protocol-parser.ts`
- `src/main/pid-command.ts`
- `src/main/control-command.ts`
- `src/main/serial-service.ts`

If the protocol changes, update the implementation and this document together.
