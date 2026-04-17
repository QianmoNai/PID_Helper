import type {
  ControlSnapshot,
  IdentificationSession,
  OptimizationConfig,
  OptimizationSession
} from "@shared/types";

interface IdentificationPrepPanelProps {
  connected: boolean;
  control: ControlSnapshot;
  draftOutput: number;
  identification: IdentificationSession;
  optimization: OptimizationSession;
  onSetDraftOutput(value: number): void;
  onSetOptimizationField<K extends keyof OptimizationConfig>(
    field: K,
    value: OptimizationConfig[K]
  ): void;
  onEnterOpenLoop(): Promise<void>;
  onApplyOutput(): Promise<void>;
  onStopOutput(): Promise<void>;
  onRestoreClosedLoop(): Promise<void>;
  onRunAutoIdentification(): Promise<void>;
  onRunClosedLoopOptimization(): Promise<void>;
  onStopClosedLoopOptimization(): void;
}

const optimizationBusy = (status: OptimizationSession["status"]): boolean =>
  status === "preparing" ||
  status === "baseline" ||
  status === "trial" ||
  status === "evaluating" ||
  status === "rolling_back";

export const IdentificationPrepPanel = ({
  connected,
  control,
  draftOutput,
  identification,
  optimization,
  onSetDraftOutput,
  onSetOptimizationField,
  onEnterOpenLoop,
  onApplyOutput,
  onStopOutput,
  onRestoreClosedLoop,
  onRunAutoIdentification,
  onRunClosedLoopOptimization,
  onStopClosedLoopOptimization
}: IdentificationPrepPanelProps) => (
  <section className="panel identification-panel">
    <div className="panel-heading">
      <div>
        <p className="eyebrow">Identification Prep</p>
        <h2>自动辨识与闭环优化</h2>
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
        <span>优化状态</span>
        <strong>{optimization.status}</strong>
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
      一键自动辨识会用开环阶跃给出 PID 初值；闭环自动优化会在闭环模式下用 PSO 粒子群搜索
      PID，并围绕测试目标值做负偏位置、目标位置、正偏位置这三个阶跃测试，综合评分更优才会保留。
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
        disabled={
          !connected ||
          identification.status === "preparing" ||
          identification.status === "running" ||
          identification.status === "analyzing"
        }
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

    <div className="optimization-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Closed Loop Optimization</p>
          <h2>闭环自动优化</h2>
        </div>
        <div className={`send-pill status-${optimization.status === "failed" ? "failed" : optimizationBusy(optimization.status) ? "sending" : "success"}`}>
          {optimization.status}
        </div>
      </div>

      <div className="field-grid optimization-grid">
        <label className="field">
          <span>测试目标值 SP</span>
          <input
            className="number-input"
            type="number"
            step="0.1"
            value={optimization.config.targetSetpoint}
            onChange={(event) =>
              onSetOptimizationField("targetSetpoint", Number(event.target.value))
            }
          />
        </label>

        <label className="field">
          <span>目标值正负变化范围</span>
          <input
            className="number-input"
            type="number"
            step="0.1"
            min={0.1}
            value={optimization.config.maxStepDelta}
            onChange={(event) =>
              onSetOptimizationField("maxStepDelta", Number(event.target.value))
            }
          />
        </label>

        <label className="field">
          <span>粒子数量</span>
          <input
            className="number-input"
            type="number"
            step="1"
            min={2}
            max={8}
            value={optimization.config.swarmSize}
            onChange={(event) =>
              onSetOptimizationField("swarmSize", Number(event.target.value))
            }
          />
        </label>

        <label className="field">
          <span>最大迭代数</span>
          <input
            className="number-input"
            type="number"
            step="1"
            min={1}
            max={12}
            value={optimization.config.maxRounds}
            onChange={(event) =>
              onSetOptimizationField("maxRounds", Number(event.target.value))
            }
          />
        </label>
      </div>

      <div className="identification-grid">
        <div className="metric-card">
          <span>优化说明</span>
          <strong>{optimization.message}</strong>
        </div>
        <div className="metric-card">
          <span>当前迭代</span>
          <strong>{optimization.round}</strong>
        </div>
        <div className="metric-card">
          <span>粒子数量</span>
          <strong>{optimization.config.swarmSize}</strong>
        </div>
        <div className="metric-card">
          <span>基线 SP</span>
          <strong>
            {optimization.baselineSetpoint !== undefined
              ? optimization.baselineSetpoint.toFixed(3)
              : "--"}
          </strong>
        </div>
        <div className="metric-card">
          <span>三位置测试点</span>
          <strong>
            {(
              optimization.config.targetSetpoint - optimization.config.maxStepDelta
            ).toFixed(3)}{" "}
            ~{" "}
            {(
              optimization.config.targetSetpoint + optimization.config.maxStepDelta
            ).toFixed(3)}
          </strong>
        </div>
        <div className="metric-card">
          <span>当前最佳分数</span>
          <strong>
            {optimization.result ? optimization.result.bestMetrics.score.toFixed(3) : "--"}
          </strong>
        </div>
      </div>

      {optimization.result ? (
        <div className="identification-grid">
          <div className="metric-card">
            <span>最佳 PID</span>
            <strong>
              {optimization.result.bestPid.p.toFixed(3)} /{" "}
              {optimization.result.bestPid.i.toFixed(3)} /{" "}
              {optimization.result.bestPid.d.toFixed(3)}
            </strong>
          </div>
          <div className="metric-card">
            <span>基线分数</span>
            <strong>{optimization.result.baselineMetrics.score.toFixed(3)}</strong>
          </div>
          <div className="metric-card">
            <span>接受次数</span>
            <strong>{optimization.result.acceptedTrials}</strong>
          </div>
          <div className="metric-card">
            <span>完成迭代</span>
            <strong>{optimization.result.roundsCompleted}</strong>
          </div>
        </div>
      ) : null}

      {optimization.latestTrial ? (
        <div className="identification-grid">
          <div className="metric-card">
            <span>最近粒子 PID</span>
            <strong>
              {optimization.latestTrial.pid.p.toFixed(3)} /{" "}
              {optimization.latestTrial.pid.i.toFixed(3)} /{" "}
              {optimization.latestTrial.pid.d.toFixed(3)}
            </strong>
          </div>
          <div className="metric-card">
            <span>最近粒子分数</span>
            <strong>{optimization.latestTrial.metrics.score.toFixed(3)}</strong>
          </div>
          <div className="metric-card">
            <span>结论</span>
            <strong>{optimization.latestTrial.accepted ? "接受" : "回退"}</strong>
          </div>
          <div className="metric-card">
            <span>原因</span>
            <strong>{optimization.latestTrial.reason}</strong>
          </div>
        </div>
      ) : null}

      <div className="button-row">
        <button
          className="primary-button"
          onClick={() => void onRunClosedLoopOptimization()}
          disabled={!connected || control.mode !== "closed" || optimizationBusy(optimization.status)}
        >
          {optimizationBusy(optimization.status) ? "优化中..." : "闭环自动优化"}
        </button>
        <button
          className="secondary-button"
          onClick={onStopClosedLoopOptimization}
          disabled={!optimizationBusy(optimization.status)}
        >
          停止优化
        </button>
      </div>
    </div>
  </section>
);
