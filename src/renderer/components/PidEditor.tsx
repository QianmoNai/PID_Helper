import type { PidSessionState, PidValues } from "@shared/types";

interface PidEditorProps {
  session: PidSessionState;
  connected: boolean;
  dirty: boolean;
  latestReportedPid?: PidValues;
  onSetDraft(field: keyof PidValues, value: number): void;
  onRestore(): void;
  onReadReported(): void;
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
  session,
  connected,
  dirty,
  latestReportedPid,
  onSetDraft,
  onRestore,
  onReadReported,
  onSend
}: PidEditorProps) => (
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

    <div className="send-feedback">
      <strong>{session.sendState.message}</strong>
      <span>
        {connected
          ? "编辑不会自动写串口，只有点击“修改参数”才会发送。"
          : "当前不可写，发送按钮会保持禁用。"}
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
        disabled={!latestReportedPid || session.sendState.status === "sending"}
      >
        读取最近反馈值
      </button>
      <button
        className="secondary-button"
        onClick={onRestore}
        disabled={session.sendState.status === "sending" || !dirty}
      >
        恢复已生效值
      </button>
      <button
        className="primary-button"
        onClick={() => void onSend()}
        disabled={!connected || session.sendState.status === "sending"}
      >
        {session.sendState.status === "sending" ? "发送中..." : "修改参数"}
      </button>
    </div>
  </section>
);
