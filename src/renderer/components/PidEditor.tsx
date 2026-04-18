import { useEffect, useState } from "react";
import type {
  ApplicationMode,
  ControlMode,
  PidSessionState,
  PidValues
} from "@shared/types";

interface PidEditorProps {
  applicationMode: ApplicationMode;
  session: PidSessionState;
  connected: boolean;
  controlMode: ControlMode;
  latestReportedPid?: PidValues;
  latestSetpoint?: number;
  onSetApplicationMode(mode: ApplicationMode): Promise<void>;
  onSetDraft(field: keyof PidValues, value: number): void;
  onReadReported(): void;
  onSendSetpoint(value: number): Promise<void>;
  onSend(): Promise<void>;
}

const fields: Array<keyof PidValues> = ["p", "i", "d"];

const sliderBoundsFor = (value: number): { min: number; max: number } => {
  const span = Math.max(2, Math.abs(value) * 1.5 + 0.5);
  return {
    min: Number((value - span).toFixed(2)),
    max: Number((value + span).toFixed(2))
  };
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
  onReadReported,
  onSendSetpoint,
  onSend
}: PidEditorProps) => {
  const [draftSetpoint, setDraftSetpoint] = useState(latestSetpoint ?? 0);
  const [setpointSending, setSetpointSending] = useState(false);
  const setpointLabel = applicationMode === "speed-loop" ? "速度目标值 SP" : "位置目标值 SP";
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
      setDraftSetpoint(latestSetpoint);
    }
  }, [latestSetpoint]);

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
          const appliedValue = session.appliedPid[field];
          const bounds = sliderBoundsFor(appliedValue || draftValue || 1);
          return (
            <div key={field} className="pid-row">
              <div className="pid-labels">
                <strong>{field.toUpperCase()}</strong>
                <span>已生效 {appliedValue.toFixed(3)}</span>
              </div>

              <input
                className="number-input"
                type="number"
                step="0.01"
                value={draftValue}
                onChange={(event) => onSetDraft(field, Number(event.target.value))}
              />

              <input
                className="range-input"
                type="range"
                step="0.01"
                min={bounds.min}
                max={bounds.max}
                value={draftValue}
                onChange={(event) => onSetDraft(field, Number(event.target.value))}
              />

              <div className="pid-readout">
                <span>草稿 {draftValue.toFixed(3)}</span>
                <small>
                  范围 {bounds.min.toFixed(2)} ~ {bounds.max.toFixed(2)}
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
            value={draftSetpoint}
            onChange={(event) => setDraftSetpoint(Number(event.target.value))}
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
            ? `最近反馈 P=${latestReportedPid.p.toFixed(3)} I=${latestReportedPid.i.toFixed(3)} D=${latestReportedPid.d.toFixed(3)}`
            : "尚未从反馈帧中读到 PID 值。"}
        </span>
      </div>

      <div className="button-row">
        <button
          className="ghost-button"
          onClick={onReadReported}
          disabled={!latestReportedPid || session.sendState.status === "sending" || setpointSending}
        >
          读取最近反馈值
        </button>
        <button
          className="secondary-button"
          onClick={() => {
            setSetpointSending(true);
            void onSendSetpoint(draftSetpoint).finally(() => {
              setSetpointSending(false);
            });
          }}
          disabled={!connected || controlMode !== "closed" || setpointSending}
        >
          {setpointSending ? setpointSendingLabel : setpointButtonLabel}
        </button>
        <button
          className="primary-button"
          onClick={() => void onSend()}
          disabled={!connected || session.sendState.status === "sending" || setpointSending}
        >
          {session.sendState.status === "sending" ? "发送中..." : "修改参数"}
        </button>
      </div>
    </section>
  );
};
