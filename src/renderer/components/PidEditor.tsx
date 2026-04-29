import { useEffect, useState } from "react";
import type {
  ApplicationMode,
  ControlMode,
  PidSessionState,
  PidValues
} from "@shared/types";
import { formatFloatValue, normalizeFloatValue } from "@shared/float-utils";
import { POSITION_ANGLE_MAX, POSITION_ANGLE_MIN } from "@shared/constants";

interface PidEditorProps {
  applicationMode: ApplicationMode;
  session: PidSessionState;
  connected: boolean;
  controlMode: ControlMode;
  latestReportedPid?: PidValues;
  latestSetpoint?: number;
  onSetApplicationMode(mode: ApplicationMode): Promise<void>;
  onSetDraft(field: keyof PidValues, value: number): void;
  onSendSetpoint(value: number): Promise<void>;
  onSend(): Promise<void>;
}

const fields: Array<keyof PidValues> = ["p", "i", "d"];
const fieldLabels: Record<keyof PidValues, string> = {
  p: "KP",
  i: "KI",
  d: "KD"
};

const sliderBoundsFor = (value: number): { min: number; max: number } => {
  const span = Math.max(2, Math.abs(value) * 1.5 + 0.5);
  return {
    min: normalizeFloatValue(value - span),
    max: normalizeFloatValue(value + span)
  };
};

const clampPositionAngle = (value: number): number =>
  Number.isFinite(value)
    ? Math.min(POSITION_ANGLE_MAX, Math.max(POSITION_ANGLE_MIN, value))
    : 0;

const formatSetpointDraft = (value: number): string =>
  Number.isFinite(value) ? formatFloatValue(value) : "";

const parseSetpointDraft = (value: string): number | undefined => {
  const trimmed = value.trim();
  if (
    trimmed === "" ||
    trimmed === "-" ||
    trimmed === "+" ||
    trimmed === "." ||
    trimmed === "-." ||
    trimmed === "+."
  ) {
    return undefined;
  }

  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
};

export const PidEditor = ({
  applicationMode,
  session,
  connected,
  controlMode,
  latestReportedPid,
  latestSetpoint,
  onSetApplicationMode,
  onSetDraft,
  onSendSetpoint,
  onSend
}: PidEditorProps) => {
  const [draftSetpoint, setDraftSetpoint] = useState(() =>
    formatSetpointDraft(latestSetpoint ?? 0)
  );
  const [setpointSending, setSetpointSending] = useState(false);
  const pidInputStep = "0.000001";
  const isPositionLoop = applicationMode === "position-loop";
  const setpointLabel = applicationMode === "speed-loop" ? "速度目标值 SP" : "位置目标角度 SP (°)";
  const setpointControlLabel =
    applicationMode === "speed-loop" ? "速度目标控制" : "位置目标控制";
  const setpointControlState =
    controlMode === "closed"
      ? applicationMode === "speed-loop"
        ? "闭环可调速度目标"
        : "闭环可调位置目标"
      : "开环不可调";
  const setpointButtonLabel =
    applicationMode === "speed-loop" ? "下发速度目标" : "下发位置目标";
  const setpointSendingLabel =
    applicationMode === "speed-loop" ? "速度目标发送中..." : "位置目标发送中...";
  const feedbackHint =
    applicationMode === "speed-loop"
      ? "PID 编辑不会自动写串口，只有点击“修改参数”才会发送；速度目标值需要单独下发。"
      : "PID 编辑不会自动写串口，只有点击“修改参数”才会发送；位置目标值需要单独下发。";

  useEffect(() => {
    if (typeof latestSetpoint === "number" && Number.isFinite(latestSetpoint)) {
      setDraftSetpoint(
        formatSetpointDraft(
          isPositionLoop ? clampPositionAngle(latestSetpoint) : latestSetpoint
        )
      );
    }
  }, [isPositionLoop, latestSetpoint]);

  useEffect(() => {
    if (isPositionLoop) {
      setDraftSetpoint((value) => {
        const parsed = parseSetpointDraft(value);
        return parsed === undefined
          ? value
          : formatSetpointDraft(clampPositionAngle(parsed));
      });
    }
  }, [isPositionLoop]);

  const parsedDraftSetpoint = parseSetpointDraft(draftSetpoint);
  const setpointInRange =
    parsedDraftSetpoint !== undefined &&
    (!isPositionLoop ||
      (parsedDraftSetpoint >= POSITION_ANGLE_MIN &&
        parsedDraftSetpoint <= POSITION_ANGLE_MAX));

  return (
    <section className="panel pid-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">PID Editing / Delivery</p>
          <h2>参数编辑与下发</h2>
        </div>
        <div className={`send-pill status-${session.sendState.status}`}>
          {session.sendState.status}
        </div>
      </div>

      <div className="field-grid">
        <label className="field">
          <span>应用背景</span>
          <select
            className="number-input"
            value={applicationMode}
            onChange={(event) =>
              void onSetApplicationMode(event.target.value as ApplicationMode)
            }
          >
            <option value="speed-loop">速度环 PID 调节模式</option>
            <option value="position-loop">位置环 PID 调节模式</option>
          </select>
        </label>
      </div>

      <div className="pid-grid">
        {fields.map((field) => {
          const draftValue = session.draftPid[field];
          const appliedValue = latestReportedPid?.[field] ?? session.appliedPid[field];
          const bounds = sliderBoundsFor(appliedValue || draftValue || 1);
          return (
            <div key={field} className="pid-row">
              <div className="pid-labels">
                <strong>{fieldLabels[field]}</strong>
                <span>已生效 {formatFloatValue(appliedValue)}</span>
              </div>

              <input
                className="number-input"
                type="number"
                step={pidInputStep}
                value={draftValue}
                onChange={(event) => onSetDraft(field, Number(event.target.value))}
              />

              <input
                className="range-input"
                type="range"
                step={pidInputStep}
                min={bounds.min}
                max={bounds.max}
                value={draftValue}
                onChange={(event) => onSetDraft(field, Number(event.target.value))}
              />

              <div className="pid-readout">
                <span>草稿 {formatFloatValue(draftValue)}</span>
                <small>
                  范围 {formatFloatValue(bounds.min)} ~ {formatFloatValue(bounds.max)}
                </small>
              </div>
            </div>
          );
        })}
      </div>

      <div className="field-grid">
        <label className="field">
          <span>{setpointLabel}</span>
          <input
            className="number-input"
            type="number"
            step="0.1"
            min={isPositionLoop ? POSITION_ANGLE_MIN : undefined}
            max={isPositionLoop ? POSITION_ANGLE_MAX : undefined}
            value={draftSetpoint}
            onChange={(event) => setDraftSetpoint(event.target.value)}
            onBlur={() => {
              const parsed = parseSetpointDraft(draftSetpoint);
              if (parsed === undefined) {
                setDraftSetpoint(formatSetpointDraft(latestSetpoint ?? 0));
                return;
              }
              if (!isPositionLoop) {
                return;
              }
              setDraftSetpoint(formatSetpointDraft(clampPositionAngle(parsed)));
            }}
          />
        </label>
        <label className="field">
          <span>{setpointControlLabel}</span>
          <input
            className="number-input"
            type="text"
            value={setpointControlState}
            readOnly
          />
        </label>
      </div>

      <div className="send-feedback">
        <strong>{session.sendState.message}</strong>
        <span>
          {connected ? feedbackHint : "当前不可写，发送按钮会保持禁用。"}
        </span>
        <span>
          {latestReportedPid
            ? `最近反馈 Kp=${formatFloatValue(latestReportedPid.p)} Ki=${formatFloatValue(latestReportedPid.i)} Kd=${formatFloatValue(latestReportedPid.d)}`
            : "尚未从反馈帧中读到 PID 值。"}
        </span>
      </div>

      <div className="button-row">
        <button
          className="primary-button"
          onClick={() => void onSend()}
          disabled={!connected || session.sendState.status === "sending" || setpointSending}
        >
          {session.sendState.status === "sending" ? "发送中..." : "修改参数"}
        </button>
        <button
          className="secondary-button"
          onClick={() => {
            const value = parseSetpointDraft(draftSetpoint);
            if (value === undefined) {
              return;
            }
            setSetpointSending(true);
            void onSendSetpoint(value).finally(() => {
              setSetpointSending(false);
            });
          }}
          disabled={
            !connected || controlMode !== "closed" || setpointSending || !setpointInRange
          }
        >
          {setpointSending ? setpointSendingLabel : setpointButtonLabel}
        </button>
      </div>
    </section>
  );
};
