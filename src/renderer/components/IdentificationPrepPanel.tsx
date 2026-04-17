import type { ControlSnapshot, IdentificationSession } from "@shared/types";

interface IdentificationPrepPanelProps {
  connected: boolean;
  control: ControlSnapshot;
  draftOutput: number;
  identification: IdentificationSession;
  onSetDraftOutput(value: number): void;
  onEnterOpenLoop(): Promise<void>;
  onApplyOutput(): Promise<void>;
  onStopOutput(): Promise<void>;
  onRestoreClosedLoop(): Promise<void>;
  onRunAutoIdentification(): Promise<void>;
}

export const IdentificationPrepPanel = ({
  connected,
  control,
  draftOutput,
  identification,
  onSetDraftOutput,
  onEnterOpenLoop,
  onApplyOutput,
  onStopOutput,
  onRestoreClosedLoop,
  onRunAutoIdentification
}: IdentificationPrepPanelProps) => (
  <section className="panel identification-panel">
    <div className="panel-heading">
      <div>
        <p className="eyebrow">Identification Prep</p>
        <h2>自动辨识准备</h2>
      </div>
      <div className={`send-pill status-${control.mode === "open" ? "sending" : "success"}`}>
        {control.mode === "open" ? "OPEN LOOP" : "CLOSED LOOP"}
      </div>
    </div>

    <div className="identification-grid">
      <div className="metric-card">
        <span>当前模式</span>
        <strong>{control.mode === "open" ? "开环" : "闭环"}</strong>
      </div>
      <div className="metric-card">
        <span>当前固定输出</span>
        <strong>{control.output.toFixed(3)}</strong>
      </div>
      <div className="metric-card">
        <span>辨识状态</span>
        <strong>{identification.status}</strong>
      </div>
      <div className="metric-card">
        <span>状态说明</span>
        <strong>{identification.message}</strong>
      </div>
    </div>

    <div className="identification-fields">
      <label className="field">
        <span>固定输出草稿（0.000 ~ 1.000）</span>
        <input
          className="number-input"
          type="number"
          step="0.01"
          min={0}
          max={1}
          value={draftOutput}
          onChange={(event) => onSetDraftOutput(Number(event.target.value))}
        />
      </label>

      <label className="field">
        <span>快速滑块</span>
        <input
          className="range-input"
          type="range"
          step="0.01"
          min={0}
          max={1}
          value={draftOutput}
          onChange={(event) => onSetDraftOutput(Number(event.target.value))}
        />
      </label>
    </div>

    <p className="inline-hint">
      点击“一键自动辨识”后，会自动执行：进入开环、归零、固定输出阶跃、采曲线、计算建议
      PID，并把结果写入下方草稿区，不会自动下发。
    </p>

    {identification.result ? (
      <div className="identification-grid">
        <div className="metric-card">
          <span>建议 P / I / D</span>
          <strong>
            {identification.result.recommendedPid.p.toFixed(3)} /{" "}
            {identification.result.recommendedPid.i.toFixed(3)} /{" "}
            {identification.result.recommendedPid.d.toFixed(3)}
          </strong>
        </div>
        <div className="metric-card">
          <span>阶跃输出</span>
          <strong>{identification.result.stepOutput.toFixed(3)}</strong>
        </div>
        <div className="metric-card">
          <span>过程增益 K</span>
          <strong>{identification.result.processGain.toFixed(3)}</strong>
        </div>
        <div className="metric-card">
          <span>L / T</span>
          <strong>
            {identification.result.deadTimeMs}ms / {identification.result.timeConstantMs}ms
          </strong>
        </div>
      </div>
    ) : null}

    <div className="button-row">
      <button
        className="primary-button"
        onClick={() => void onRunAutoIdentification()}
        disabled={!connected || identification.status === "preparing" || identification.status === "running" || identification.status === "analyzing"}
      >
        {identification.status === "preparing" ||
        identification.status === "running" ||
        identification.status === "analyzing"
          ? "辨识中..."
          : "一键自动辨识"}
      </button>
      <button
        className="secondary-button"
        onClick={() => void onEnterOpenLoop()}
        disabled={
          !connected ||
          control.mode === "open" ||
          identification.status === "preparing" ||
          identification.status === "running" ||
          identification.status === "analyzing"
        }
      >
        进入开环
      </button>
      <button
        className="primary-button"
        onClick={() => void onApplyOutput()}
        disabled={
          !connected ||
          control.mode !== "open" ||
          identification.status === "preparing" ||
          identification.status === "running" ||
          identification.status === "analyzing"
        }
      >
        应用固定输出
      </button>
      <button
        className="secondary-button"
        onClick={() => void onStopOutput()}
        disabled={!connected || control.mode !== "open"}
      >
        输出归零
      </button>
      <button
        className="ghost-button"
        onClick={() => void onRestoreClosedLoop()}
        disabled={!connected}
      >
        恢复闭环
      </button>
    </div>
  </section>
);
