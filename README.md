**English** | [简体中文](README.zh-CN.md)

# PID Helper

Desktop PID tuning assistant for a serial-connected controller. It is an Electron, React, and TypeScript app (version 0.1.0 in `package.json`).

![PID Helper main window](assets/pid-helper-1.jpg)

PID Helper main window

![Automatic identification and step-response test](assets/pid-helper-2.jpg)

Automatic identification and step-response test

![Closed-loop optimization and the curve window](assets/pid-helper-3.jpg)

Closed-loop optimization and the curve window

The app opens a serial port, plots `target / actual / input / error`, and can send PID values, run speed-loop identification, run a closed-loop step test, and run closed-loop optimization.

The interface has two backgrounds:

- Speed-loop PID tuning
- Position-loop PID tuning

Switching the background changes labels, the default identification-duration preset, and the `APPMODE` command. It does not switch in a cascaded position-loop identifier. Position-loop mode is a single-loop reference: setpoints are angles from `-180°` to `180°`, and one-click identification is not offered there.

## Features

- Serial connection and Mock Replay. Real ports are listed, and the built-in `MOCK:REPLAY` port (`Mock Replay Device`) runs the same command path without hardware.
- Live curves for target, actual, control input, and error. **窗口显示** opens the same 30-second window in its own window.
- PID draft editing. **修改参数** sends `P / I / D` and waits for an ACK. Editing the draft does not write the port.
- Applied PID readout. The “已生效” values prefer `kp / ki / kd` from the latest sample frame, and fall back to the last PID that was acknowledged locally.
- Separate setpoint send. **下发速度目标** or **下发位置目标** sends `SP` only while the loop is closed.
- Manual open loop. **进入开环**, **下发固定输出**, **停止输出**, and **恢复闭环** send `MODE` and `OUT`. The host clamps the output draft to `0.000 ~ 1.000`. The draft starts at `0.15`.
- Speed-loop one-click identification. **一键自动辨识** runs a closed-loop `P -> I -> D` search around the current speed setpoint and then sends the recommended PID. The panel is hidden in position-loop mode.
- Step-response test. A fixed closed-loop path, `SP -> SP - range -> SP -> SP + range -> SP`, with per-segment metrics. It does not search for a new PID.
- Closed-loop optimization. Staged tuning or PSO, scored on a three-point step around the center setpoint. Templates are balanced, conservative, and actuator-friendly. Advanced options add custom weights.
- Raw TX/RX in **数据流详情**, and the log file in **日志详情**.

## Quick start

Install dependencies:

```bash
npm install
```

Run in development:

```bash
npm run dev
```

Run tests:

```bash
npm test
```

`npm run test:watch` starts Vitest in watch mode. `npm run build` runs `electron-vite build`. `npm run preview` serves the built renderer.

`package.json` does not declare a Node.js engine range. The scripts above are the ones the repository defines.

Windows x64 packages are the only electron-builder targets in this tree:

```bash
npm run pack:win
npm run dist:win
```

- `pack:win` builds an unpacked directory: `release/win-unpacked/PID Helper.exe`
- `dist:win` builds the portable file and the NSIS installer

With the current `0.1.0` version and `productName` `PID Helper`, those artifacts are named:

- `release/PID Helper-Portable-0.1.0.exe`
- `release/PID Helper-Setup-0.1.0.exe`

The NSIS installer is not one-click and allows a custom directory. If Windows code-signing discovery blocks the pack step, this command turns that discovery off and skips editing the executable signature:

```powershell
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
npm run build
npx electron-builder --win portable nsis --x64 --config.win.signAndEditExecutable=false
```

## Basic use

1. Open the app. The default port is `MOCK:REPLAY` at `115200` 8N1. Baud choices are `9600`, `57600`, `115200`, and `230400`. Data bits are 7 or 8, stop bits are 1 or 2, and parity is none, even, or odd.
2. Click **打开串口** and wait until the curves move.
3. Under **参数编辑与下发**, choose the speed-loop or position-loop background.
4. Change the PID draft if needed, then click **修改参数**. Send the setpoint with the separate setpoint button. That button stays disabled in open loop.
5. For a speed-loop starting point, open **自动辨识**, set a non-zero speed SP (absolute value at least `0.5`), and click **一键自动辨识**. Position-loop mode does not show this panel. Use manual PID, the step test, or closed-loop optimization there.
6. To inspect the current PID, open **阶跃响应测试**, set SP and the plus/minus range, and start the test. The loop must already be closed.
7. To search, open the closed-loop optimizer, choose staged tuning or PSO, choose a score template, and start **速度环自动优化** or **位置环自动优化**.
8. Use **开环输出与模式切换** when you need a fixed open-loop output. Restore closed loop before a step test or optimization run.

## Speed-loop identification

One-click identification follows the speed-loop background only.

- The run stays in closed loop.
- It uses the speed SP on the identification form as the single test point.
- `P` is searched with `I = 0` and `D = 0`. The pure-P score prefers a steady error of about `18%`, inside `15% ~ 20%`.
- `I` then starts at `0` and increases in small steps while `P` stays fixed and `D` stays `0`.
- `D` then starts at `0` with `P` and `I` fixed, and is kept only while it does not make the response worse.
- The recommended PID is sent automatically. When the run ends, the session returns to closed loop and sets the setpoint to the identification SP. If the search throws, or the final PID send does not get an ACK, it tries to write back the PID from before the run.

The duration field defaults to `3.0s` in speed-loop mode and can be set from `1.5s` to `30s`. That value is a reference cap for one observation. Each stage clamps it again:

- `P`: `1.8s ~ 3.2s`, using `55%` of the reference
- `I`: `2.4s ~ 4.2s`, using `75%` of the reference
- `D`: `2.0s ~ 3.6s`, using `65%` of the reference

At the default `3s` reference those clamps land on `1.8s`, `2.4s`, and `2.0s`. There is a `900ms` settle after each setpoint write and before the PID write. The `P` search tries at most 18 candidates.

The quality line says **已稳定** when the chosen `D` stage ends with overshoot at or below `12%` and actual ripple at or below `8%`. Otherwise it says **未完全稳定** and still keeps the PID it found.

`src/shared/pid-identification.ts` still contains `estimatePidFromStepResponse`, an open-loop step estimator for process gain `K`, dead time `L`, and time constant `T`. `runAutoIdentification` does not call it. Position-loop mode returns immediately with “位置环背景下不启用自动辨识，请使用阶跃响应测试或闭环自动优化”. Speed-loop mode returns when the staged search finishes. The open-loop buttons remain the way to send `MODE` and `OUT` by hand.

Switching to position-loop mode resets the hidden duration preset to `8s`. That preset is not shown, and identification does not run.

## Step-response test

The step test watches the PID already in effect. It writes that PID once at the start (Mock Replay raises it to a small floor first), confirms closed loop, then only changes `SP`. It does not compute an optimization score and does not search for a better PID.

Path, after a `2.5s` capture at the center SP:

```text
SP -> SP - range -> SP -> SP + range -> SP
```

Each of the four segments is captured for `4s`. The panel shows, for each segment, the target, settling time, and steady-state error. The summary shows settling time, steady-state error, and overshoot. The metric record also keeps ITAE and control ripple.

In position-loop mode every point is limited to `-180° ~ 180°`. The test refuses to start when the three points are closer than `0.1`.

## Closed-loop optimization

Optimization builds candidate PIDs around the PID currently in effect and keeps a candidate only when the closed-loop step score accepts it. The form starts at strategy **分阶段整定**, template **保守型**, center SP `24`, and range `6`.

- Staged tuning follows `P -> I -> D -> a small final trim`. The `P` stage keeps the current `I` and `D`. The `I` stage takes small integral steps. The `D` stage tries derivative when overshoot or ripple is high. A fast pre-check can reject an obviously risky candidate before the full three-point run.
- PSO searches a small swarm around the current PID. Swarm size is `2 ~ 8` (default `4`). Iterations are `1 ~ 12` (default `3`). Each particle is pre-screened first.

Score templates:

- **平衡型**: ITAE `45%`, overshoot `20%`, settling time `20%`, steady error `10%`, control ripple `5%`.
- **保守型**: ITAE `35%`, overshoot `30%`, settling time `15%`, steady error `10%`, control ripple `10%`. This is the default.
- **执行器保护型**: ITAE `30%`, overshoot `20%`, settling time `15%`, steady error `10%`, control ripple `25%`.
- **自定义权重**: shown only while advanced options are on. The five sliders are stored as percentages and normalized to 100%. The initial custom weights are `20%` each. Turning advanced options off while this template is selected returns the template to **保守型**.

Advanced options also store the staged candidate percentages and the micro-adjustment percent. Each staged percentage produces a negative candidate and a positive candidate.

During a trial the actual value will not sit on the target. That is the candidate under test. Whether it is kept depends on the score and the safety check.

## Mock Replay

`MOCK:REPLAY` is always offered so the UI, frame parser, ACK path, identification, step test, and optimizer can be exercised without a device.

The mock session:

- streams sample frames
- accepts `PID`, `MODE`, `OUT`, `SP`, and `APPMODE`
- returns ACKs
- simulates an open-loop step
- simulates closed-loop tracking with actuator lag, a deadband, delay, and noise

It is not a full motor model. A real plant still needs its own limits, protection, and a careful first tune.

## Serial protocol

The live protocol is little-endian binary. It is not the older text `STX / ETX + checksum` framing.

Uplink sample frame:

```text
[timestamp_ms, actual, target, input, error, kp, ki, kd] + 00 00 80 7f
```

`timestamp_ms` is `uint32` little-endian. The other seven fields are `float32` little-endian. The payload is `32` bytes. The four tail bytes are the `float +Inf` pattern `0x7F800000`.

Uplink ACK, four `float32` values plus the same tail:

```text
[commandId, statusCode, value, seq] + 00 00 80 7f
```

`statusCode` is `1` for success and `0` for failure. The host waits for one ACK at a time, checks `commandId` and `seq`, and times out at `1500ms`.

Downlink command, 17 bytes:

```text
AA 55 cmd seq arg0 arg1 arg2 sum
```

`arg0 / arg1 / arg2` are `float32` little-endian. `sum` is the low 8 bits of the sum of the first 16 bytes.

| cmd | Command | Arguments |
| --- | --- | --- |
| `1` | `PID` | `kp`, `ki`, `kd` |
| `2` | `MODE` | `1.0` open, `0.0` closed; the other two arguments are `0` |
| `3` | `OUT` | open-loop output, clamped to `0 ~ 1` before send |
| `4` | `SP` | setpoint. In position-loop mode this is an angle from `-180` to `180` |
| `5` | `APPMODE` | `0` speed-loop, `1` position-loop |

An image preamble in the JustFloat / FireWater style is recognized and skipped. This app has no image view.

Field-level rules, ACK `value` meanings, and the firmware checklist:

- [docs/protocol.md](docs/protocol.md) (Chinese) · [docs/protocol.en.md](docs/protocol.en.md)
- [docs/lower-controller-requirements.md](docs/lower-controller-requirements.md) (Chinese) · [docs/lower-controller-requirements.en.md](docs/lower-controller-requirements.en.md)
- [docs/README.md](docs/README.md)

The host sends these commands and the mock port answers them. A real controller has to implement the same frames, including `APPMODE` and its ACK, if the background switch should change which PID the device is tuning.

## Repository layout

```text
src/main/       Electron main process, serial port, parser, log, windows
src/renderer/   React UI, session store, chart, and panels
src/shared/     PID math, protocol helpers, and shared types
tests/          Vitest unit tests and serial mock flows
docs/           Protocol and controller requirements
assets/         README screenshots
release/        Windows pack output (gitignored)
```

`openspec/changes/pid-serial-tuning-assistant/` is the original change proposal. It is not the user guide.

## Local persistence

Electron `userData` stores:

- `pid-helper.settings.json`: last port settings, last PID that received an ACK, current application background, and optimization preferences (template, custom weights, staged percentages, micro-adjustment, advanced-options visibility)
- `logs/pid-helper.log`: the file shown by **日志详情**

## Troubleshooting

- If **已生效** does not change after a PID send, check that sample frames keep reporting the `kp / ki / kd` the device is actually using.
- Speed-loop identification refuses a setpoint whose absolute value is below `0.5`.
- If identification reports that it did not fully settle, the PID is still delivered. Raise the reference duration if the stage windows are too short for the plant.
- While optimization is trying candidates, actual and target will differ. The final keep-or-rollback decision is the score and the safety check.
- If a Windows pack says the output file is in use, close the running `PID Helper.exe` or wait for the file lock to clear.

## Limits

- One device and one loop at a time.
- The sample buffer keeps the last `30s` and at most `600` samples. The chart draws at most `240` points and refreshes every `100ms`.
- Speed-loop identification is a starting point, not a proof of the best closed-loop PID.
- Position-loop mode reuses the single-loop step score for tests and optimization. It does not run one-click identification, and it is not a cascaded position-loop identifier.
- Position setpoints are angles from `-180°` to `180°`.
- Mock Replay does not cover every noise, delay, saturation, or mechanical fault of a real motor.
- electron-builder in this repository targets Windows x64 portable and NSIS only.

---

[简体中文](README.zh-CN.md) · [Doc index](docs/README.md)
