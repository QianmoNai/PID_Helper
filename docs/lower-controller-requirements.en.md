# PID Helper controller requirements

**English** | [简体中文](lower-controller-requirements.md)

[English overview](../README.md) · [中文总览](../README.zh-CN.md) · [Doc index](README.md)

## 1. Purpose

This note is for controller or firmware authors. It is the minimum serial behavior PID Helper needs.

The live protocol is not the older text `STX/ETX + checksum` protocol. It is:

- a little-endian binary numeric stream
- sample frames and ACK frames that still end in `00 00 80 7f`
- fixed-length host commands with a header and a checksum
- a sample frame of `1 * uint32 + 7 * float32`
- PID terms written here as `Kp / Ki / Kd`. The code fields are `p / i / d`.

The full field rules are in [protocol.en.md](protocol.en.md). The Chinese original is [protocol.md](protocol.md).

## 2. Commands the controller must accept

```text
AA 55 cmd seq arg0 arg1 arg2 sum
```

- `cmd`, `seq`, and `sum` are single bytes.
- `arg0`, `arg1`, and `arg2` are `float32` little-endian.
- `sum` is the low 8 bits of the sum of the first 16 bytes.

### 2.1 PID

```text
AA 55 01 seq kp ki kd sum
```

- Switch to the new PID when the command is applied.
- Read `kp / ki / kd` as `float32` little-endian.
- Return `ACK(PID)`.

### 2.2 Control mode

```text
AA 55 02 seq mode 0.0 0.0 sum
```

- `mode = 1.0f`: open loop
- `mode = 0.0f`: closed loop

Switch the real control mode, then return `ACK(MODE)`.

### 2.3 Open-loop output

```text
AA 55 03 seq output 0.0 0.0 sum
```

- Apply it only in open loop.
- Clamp again to a range that is safe for the plant.
- Read `output` as `float32` little-endian.
- Return `ACK(OUT)`.

### 2.4 Closed-loop setpoint

```text
AA 55 04 seq setpoint 0.0 0.0 sum
```

- Apply it only in closed loop.
- Switch the setpoint when the command is applied.
- Read `setpoint` as `float32` little-endian.
- In position-loop mode, `setpoint` is an angle from `-180.0` to `180.0`.
- Return `ACK(SP)`.

### 2.5 Application background

```text
AA 55 05 seq appmode 0.0 0.0 sum
```

- `appmode = 0.0f`: speed-loop PID tuning
- `appmode = 1.0f`: position-loop PID tuning

Switch the PID object being tuned. This is not open/closed `MODE`. Return `ACK(APPMODE)`.

## 3. ACK the controller must return

```text
[commandId, statusCode, value, seq] + tail
```

- `commandId` is the command this ACK answers.
- `statusCode = 1` means success.
- `statusCode = 0` means failure.
- `value` is the extra return value from [protocol.en.md](protocol.en.md).
- `seq` must echo the sequence from the host command.

Command ids: `1` PID, `2` MODE, `3` OUT, `4` SP, `5` APPMODE.

Suggestions:

- Return the ACK after the command has actually taken effect.
- Keep the ACK at 4 fields so the host can separate it from the 8-field sample.
- Prefer a reply within `200ms`.
- Do not exceed the host timeout of `1500ms`.

The `200ms` figure is a bring-up suggestion from this note. The timeout enforced by the host is `1500ms`.

## 4. Sample frames the controller must keep sending

The host accepts only this 8-field layout:

```text
[timestamp_ms, actual, target, input, error, kp, ki, kd] + tail
```

- `timestamp_ms` is `uint32` little-endian, from the device sample clock.
- `actual / target / input / error / kp / ki / kd` are `float32` little-endian.
- The payload is exactly `1 * uint32 + 7 * float32 = 32` bytes.
- `kp / ki / kd` are the values actually in effect, not an echo of the last draft.

## 5. Image preamble

If the controller sends an image, it may prefix it with:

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

followed by exactly `IMG_SIZE` image bytes.

The host recognizes that preamble, skips the bytes, and does not display the image.

## 6. What each feature needs

| Feature | The controller must provide |
| --- | --- |
| Live chart | A continuous sample stream |
| PID edit | `PID` command + `PID` ACK |
| Enter open loop | `MODE(open)` + `MODE` ACK |
| Fixed output | `OUT` command + `OUT` ACK |
| Return to closed loop | `MODE(closed)` + `MODE` ACK |
| Setpoint | `SP` command + `SP` ACK |
| Background switch | `APPMODE` command + `APPMODE` ACK |
| Speed-loop one-click identification | `MODE(closed)` / `SP` / `PID` plus continuous samples. Position-loop mode does not run identification |
| Step-response test | `PID` / `SP` plus continuous samples |
| Closed-loop optimization | `PID` / `SP` plus continuous samples |

## 7. Bring-up checklist

1. The controller sends stable 8-field sample frames.
2. The host shows `actual / target / input / error`.
3. A PID command returns the correct ACK.
4. A MODE command returns the correct ACK.
5. An OUT command returns the correct ACK.
6. An SP command returns the correct ACK.
7. An APPMODE command returns the correct ACK and switches the PID object being tuned.
8. In open loop, `actual` moves when `OUT` changes.
9. In closed loop, `target` moves when `SP` changes.
10. Reported `kp / ki / kd` are the values actually in effect.
