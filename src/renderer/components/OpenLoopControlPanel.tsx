import type {
  ApplicationMode,
  ControlSnapshot,
  IdentificationSession
} from "@shared/types";
import { formatFloatValue } from "@shared/float-utils";

interface OpenLoopControlPanelProps {
  applicationMode: ApplicationMode;
  connected: boolean;
  control: ControlSnapshot;
  draftOutput: number;
  identification: IdentificationSession;
  onSetDraftOutput(value: number): void;
  onEnterOpenLoop(): Promise<void>;
  onApplyOutput(): Promise<void>;
  onStopOutput(): Promise<void>;
  onRestoreClosedLoop(): Promise<void>;
}

const identificationBusy = (status: IdentificationSession["status"]): boolean =>
  status === "preparing" || status === "running" || status === "analyzing";

export const OpenLoopControlPanel = ({
  applicationMode,
  connected,
  control,
  draftOutput,
  identification,
  onSetDraftOutput,
  onEnterOpenLoop,
  onApplyOutput,
  onStopOutput,
  onRestoreClosedLoop
}: OpenLoopControlPanelProps) => {
  const outputLabel =
    applicationMode === "speed-loop" ? "当前开环固定输出" : "当前辨识激励输出";
  const draftOutputLabel =
    applicationMode === "speed-loop"
      ? "手动开环固定输出草稿（0.000 ~ 1.000）"
      : "辨识激励草稿（0.000 ~ 1.000）";
  const busy = identificationBusy(identification.status);

  return (
    <section className="panel open-loop-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Open Loop Control</p>
          <h2>开环输出与模式切换</h2>
        </div>
        <div
          className={`send-pill status-${control.mode === "open" ? "sending" : "success"}`}
        >
          {control.mode === "open" ? "OPEN LOOP" : "CLOSED LOOP"}
        </div>
      </div>

      <div className="identification-grid">
        <div className="metric-card">
          <span>当前控制模式</span>
          <strong>{control.mode === "open" ? "开环" : "闭环"}</strong>
        </div>
        <div className="metric-card">
          <span>{outputLabel}</span>
          <strong>{formatFloatValue(control.output)}</strong>
        </div>
      </div>

      <div className="open-loop-fields">
        <label className="field">
          <span>{draftOutputLabel}</span>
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
        进入开环后，可通过“下发固定输出”把草稿值发送给下位机；恢复闭环只切回闭环模式。
      </p>

      <div className="button-row">
        <button
          className="secondary-button"
          onClick={() => void onEnterOpenLoop()}
          disabled={!connected || control.mode === "open" || busy}
        >
          进入开环
        </button>
        <button
          className="primary-button"
          onClick={() => void onApplyOutput()}
          disabled={!connected || control.mode !== "open" || busy}
        >
          下发固定输出
        </button>
        <button
          className="ghost-button"
          onClick={() => void onStopOutput()}
          disabled={!connected || control.mode !== "open" || busy}
        >
          停止输出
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
};
