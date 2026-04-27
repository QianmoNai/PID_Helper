import type {
  ApplicationMode,
  ControlSnapshot,
  IdentificationSession,
  OptimizationConfig,
  OptimizationSession
} from "@shared/types";
import {
  getOptimizationScoreProfileDescription,
  getOptimizationScoreProfileLabel,
  getOptimizationScoreWeights,
  getOptimizationStrategyDescription,
  getOptimizationStrategyLabel,
  listOptimizationScoreProfiles,
  listOptimizationStrategies
} from "@shared/pid-optimizer";

interface IdentificationPrepPanelProps {
  applicationMode: ApplicationMode;
  connected: boolean;
  control: ControlSnapshot;
  draftOutput: number;
  autoIdentificationCaptureMs: number;
  identification: IdentificationSession;
  optimization: OptimizationSession;
  onSetDraftOutput(value: number): void;
  onSetAutoIdentificationCaptureMs(value: number): void;
  onSetOptimizationField<K extends keyof OptimizationConfig>(
    field: K,
    value: OptimizationConfig[K]
  ): void;
  onEnterOpenLoop(): Promise<void>;
  onApplyOutput(): Promise<void>;
  onStopOutput(): Promise<void>;
  onRestoreClosedLoop(): Promise<void>;
  onRunAutoIdentification(): Promise<void>;
  onRunClosedLoopStepTest(): Promise<void>;
  onRunClosedLoopOptimization(): Promise<void>;
  onStopClosedLoopOptimization(): void;
}

const optimizationBusy = (status: OptimizationSession["status"]): boolean =>
  status === "preparing" ||
  status === "step-testing" ||
  status === "baseline" ||
  status === "trial" ||
  status === "evaluating" ||
  status === "rolling_back";

export const IdentificationPrepPanel = ({
  applicationMode,
  connected,
  control,
  draftOutput,
  autoIdentificationCaptureMs,
  identification,
  optimization,
  onSetDraftOutput,
  onSetAutoIdentificationCaptureMs,
  onSetOptimizationField,
  onEnterOpenLoop,
  onApplyOutput,
  onStopOutput,
  onRestoreClosedLoop,
  onRunAutoIdentification,
  onRunClosedLoopStepTest,
  onRunClosedLoopOptimization,
  onStopClosedLoopOptimization
}: IdentificationPrepPanelProps) => {
  const scoreProfileOptions = listOptimizationScoreProfiles();
  const strategyOptions = listOptimizationStrategies();
  const strategyLabel = getOptimizationStrategyLabel(optimization.config.strategy);
  const strategyDescription = getOptimizationStrategyDescription(
    optimization.config.strategy
  );
  const scoreProfileLabel = getOptimizationScoreProfileLabel(
    optimization.config.scoreProfile
  );
  const scoreProfileDescription = getOptimizationScoreProfileDescription(
    optimization.config.scoreProfile
  );
  const scoreWeights = getOptimizationScoreWeights(optimization.config.scoreProfile);
  const applicationModeSummary =
    applicationMode === "speed-loop"
      ? "当前所有自动辨识和闭环自动优化，都按单回路速度环调节语境展示。"
      : "当前界面已切换为位置环调节背景，便于按位置目标、位置响应来组织联调。";
  const identificationHint =
    applicationMode === "speed-loop"
      ? "一键自动辨识会用开环阶跃给出速度环 PID 初值；闭环自动优化可选择分阶段整定或 PSO 粒子群，并围绕测试目标值做负偏位置、目标位置、正偏位置这三个阶跃测试，综合评分更优才会保留。"
      : "当前已切换到位置环背景。现有自动辨识与闭环自动优化仍复用单回路阶跃辨识与跟踪评分流程，可作为位置环联调参考，但不等同于串级位置环专用辨识。";
  const optimizationHint =
    applicationMode === "speed-loop"
      ? "速度目标值 SP 表示自动优化时重点考察的中心目标值；目标值正负变化范围表示会围绕该中心目标值向下、向上各偏移多少，形成三位置测试点。阶跃响应测试会按 SP -> 负偏位置 -> 目标位置 -> 正偏位置 -> 目标位置 的四段路径执行。"
      : "位置目标值 SP 表示自动优化时重点考察的中心目标值；目标值正负变化范围表示围绕该中心位置向下、向上各偏移多少，形成三位置测试点。阶跃响应测试会按 SP -> 负偏位置 -> 目标位置 -> 正偏位置 -> 目标位置 的四段路径执行。";
  const outputLabel =
    applicationMode === "speed-loop" ? "当前固定输出" : "当前辨识激励输出";
  const draftOutputLabel =
    applicationMode === "speed-loop"
      ? "固定输出草稿（0.000 ~ 1.000）"
      : "辨识激励草稿（0.000 ~ 1.000）";
  const optimizationTitle =
    applicationMode === "speed-loop" ? "速度环闭环自动优化" : "位置环闭环自动优化";
  const targetSetpointLabel =
    applicationMode === "speed-loop" ? "速度目标值 SP" : "位置目标值 SP";
  const targetRangeLabel =
    applicationMode === "speed-loop" ? "目标值正负变化范围" : "位置目标正负变化范围";
  const baselineLabel = applicationMode === "speed-loop" ? "基线 SP" : "基线位置 SP";
  const optimizeButtonLabel =
    applicationMode === "speed-loop" ? "速度环自动优化" : "位置环自动优化";
  const stepTestButtonLabel = "阶跃响应测试";
  const stepTestRunning =
    optimization.activeTask === "step-test" && optimizationBusy(optimization.status);
  const optimizationRunningNow =
    optimization.activeTask === "optimization" && optimizationBusy(optimization.status);
  const stepTestStatusLabel =
    optimization.activeTask === "step-test"
      ? optimization.status
      : optimization.stepTest
        ? "success"
        : "idle";
  const optimizationStatusLabel =
    optimization.activeTask === "optimization"
      ? optimization.status
      : optimization.result || optimization.latestTrial
        ? "success"
        : "idle";
  const stepTestMessage =
    optimization.activeTask === "step-test"
      ? optimization.message
      : optimization.stepTest
        ? "最近一次阶跃响应测试结果如下。"
        : "等待执行阶跃响应测试。";
  const optimizationMessage =
    optimization.activeTask === "optimization"
      ? optimization.message
      : optimization.result || optimization.latestTrial
        ? "最近一次闭环自动优化结果如下。"
        : "等待执行闭环自动优化。";
  const identificationCaptureSeconds = autoIdentificationCaptureMs / 1000;
  const identificationCaptureHint =
    applicationMode === "speed-loop"
      ? `自动辨识会固定采样 ${identificationCaptureSeconds.toFixed(1)} 秒后计算速度环 PID 初值；稳态检测只作为采样质量提示，不再决定是否结束。`
      : `自动辨识会固定采样 ${identificationCaptureSeconds.toFixed(1)} 秒后计算位置环 PID 初值；若质量提示未完全稳定，可以适当延长采样时长。`;

  return (
    <section className="panel identification-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Identification Prep</p>
          <h2>自动辨识</h2>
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
          <strong>{control.output.toFixed(3)}</strong>
        </div>
        <div className="metric-card">
          <span>辨识状态</span>
          <strong>{identification.status}</strong>
        </div>
        <div className="metric-card">
          <span>辨识采样时长</span>
          <strong>{identificationCaptureSeconds.toFixed(1)}s</strong>
        </div>
      </div>

      <p className="inline-hint">{applicationModeSummary}</p>

      <div className="identification-fields">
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

        <label className="field">
          <span>自动辨识采样时长（秒）</span>
          <input
            className="number-input"
            type="number"
            step="0.5"
            min={1.5}
            max={30}
            value={identificationCaptureSeconds}
            onChange={(event) =>
              onSetAutoIdentificationCaptureMs(Number(event.target.value) * 1000)
            }
          />
        </label>
      </div>

      <p className="inline-hint">{identificationHint}</p>
      <p className="inline-hint">{identificationCaptureHint}</p>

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
          {identification.quality ? (
            <div className="metric-card">
              <span>采样质量</span>
              <strong>{identification.quality.steady ? "已稳定" : "未完全稳定"}</strong>
              <span>{identification.quality.message}</span>
            </div>
          ) : null}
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
          className="ghost-button"
          onClick={() => void onRestoreClosedLoop()}
          disabled={!connected}
        >
          恢复闭环
        </button>
      </div>

      <div className="optimization-panel">
        <div className="workflow-subpanel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Step Response Test</p>
              <h2>阶跃响应测试</h2>
            </div>
            <div
              className={`send-pill status-${
                stepTestStatusLabel === "failed"
                  ? "failed"
                  : stepTestRunning
                    ? "sending"
                    : stepTestStatusLabel === "success"
                      ? "success"
                      : ""
              }`}
            >
              {stepTestStatusLabel}
            </div>
          </div>

          <div className="identification-grid">
            <div className="metric-card">
              <span>测试说明</span>
              <strong>{stepTestMessage}</strong>
            </div>
            <div className="metric-card">
              <span>当前段序</span>
              <strong>{stepTestRunning ? optimization.round : "--"}</strong>
            </div>
            <div className="metric-card">
              <span>中心 SP</span>
              <strong>
                {optimization.stepTest
                  ? optimization.stepTest.centerSetpoint.toFixed(3)
                  : optimization.config.targetSetpoint.toFixed(3)}
              </strong>
            </div>
            <div className="metric-card">
              <span>测试路径</span>
              <strong>
                {optimization.stepTest
                  ? `${optimization.stepTest.centerSetpoint.toFixed(3)} -> ${optimization.stepTest.targets[0].toFixed(3)} -> ${optimization.stepTest.targets[1].toFixed(3)} -> ${optimization.stepTest.targets[2].toFixed(3)} -> ${optimization.stepTest.centerSetpoint.toFixed(3)}`
                  : `${optimization.config.targetSetpoint.toFixed(3)} -> ${(optimization.config.targetSetpoint - optimization.config.maxStepDelta).toFixed(3)} -> ${optimization.config.targetSetpoint.toFixed(3)} -> ${(optimization.config.targetSetpoint + optimization.config.maxStepDelta).toFixed(3)} -> ${optimization.config.targetSetpoint.toFixed(3)}`}
              </strong>
            </div>
          </div>

          {optimization.stepTest ? (
            <div className="identification-grid">
              <div className="metric-card">
                <span>测试 PID</span>
                <strong>
                  {optimization.stepTest.pid.p.toFixed(3)} /{" "}
                  {optimization.stepTest.pid.i.toFixed(3)} /{" "}
                  {optimization.stepTest.pid.d.toFixed(3)}
                </strong>
              </div>
              <div className="metric-card">
                <span>综合调节时间</span>
                <strong>{optimization.stepTest.summaryMetrics.settlingTimeMs.toFixed(0)}ms</strong>
              </div>
              <div className="metric-card">
                <span>综合稳态误差</span>
                <strong>{optimization.stepTest.summaryMetrics.steadyError.toFixed(3)}</strong>
              </div>
              <div className="metric-card">
                <span>综合超调</span>
                <strong>{optimization.stepTest.summaryMetrics.overshoot.toFixed(3)}</strong>
              </div>
            </div>
          ) : null}

          {optimization.stepTest ? (
            <div className="identification-grid">
              {optimization.stepTest.points.map((point) => (
                <div key={`${point.label}-${point.targetSetpoint}`} className="metric-card">
                  <span>{point.label}</span>
                  <strong>
                    {point.targetSetpoint.toFixed(3)} / {point.metrics.settlingTimeMs.toFixed(0)}ms
                  </strong>
                  <span>稳态误差 {point.metrics.steadyError.toFixed(3)}</span>
                </div>
              ))}
            </div>
          ) : null}

          <div className="field-grid optimization-grid">
            <label className="field">
              <span>{targetSetpointLabel}</span>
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
              <span>{targetRangeLabel}</span>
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
          </div>

          <div className="button-row">
            <button
              className="primary-button"
              onClick={() => void onRunClosedLoopStepTest()}
              disabled={
                !connected || control.mode !== "closed" || optimizationBusy(optimization.status)
              }
            >
              {stepTestRunning ? "测试中..." : stepTestButtonLabel}
            </button>
            <button
              className="secondary-button"
              onClick={onStopClosedLoopOptimization}
              disabled={!stepTestRunning}
            >
              停止测试
            </button>
          </div>
        </div>

        <div className="workflow-subpanel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Closed Loop Optimization</p>
              <h2>{optimizationTitle}</h2>
            </div>
            <div
              className={`send-pill status-${
                optimizationStatusLabel === "failed"
                  ? "failed"
                  : optimizationRunningNow
                    ? "sending"
                    : optimizationStatusLabel === "success"
                      ? "success"
                      : ""
              }`}
            >
              {optimizationStatusLabel}
            </div>
          </div>

          <div className="field-grid optimization-grid">
            <label className="field">
              <span>优化策略</span>
              <select
                className="number-input"
                value={optimization.config.strategy}
                onChange={(event) =>
                  onSetOptimizationField(
                    "strategy",
                    event.target.value as OptimizationConfig["strategy"]
                  )
                }
              >
                {strategyOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>PSO 粒子数量</span>
              <input
                className="number-input"
                type="number"
                step="1"
                min={2}
                max={8}
                value={optimization.config.swarmSize}
                disabled={optimization.config.strategy !== "pso"}
                onChange={(event) =>
                  onSetOptimizationField("swarmSize", Number(event.target.value))
                }
              />
            </label>

            <label className="field">
              <span>PSO 最大迭代数</span>
              <input
                className="number-input"
                type="number"
                step="1"
                min={1}
                max={12}
                value={optimization.config.maxRounds}
                disabled={optimization.config.strategy !== "pso"}
                onChange={(event) =>
                  onSetOptimizationField("maxRounds", Number(event.target.value))
                }
              />
            </label>

            <label className="field">
              <span>评分模板</span>
              <select
                className="number-input"
                value={optimization.config.scoreProfile}
                onChange={(event) =>
                  onSetOptimizationField(
                    "scoreProfile",
                    event.target.value as OptimizationConfig["scoreProfile"]
                  )
                }
              >
                {scoreProfileOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="inline-hint">{optimizationHint}</p>
          <p className="inline-hint">
            当前策略：{strategyLabel}。{strategyDescription}
          </p>
          <p className="inline-hint">
            {"分阶段整定按 P -> I -> D -> 小范围微调执行；PSO 会采用保守小步搜索，并先做单点快速预筛。"}
          </p>
          <p className="inline-hint">
            当前模板：{scoreProfileLabel}。{scoreProfileDescription}
          </p>
          <p className="inline-hint">
            权重分配：ITAE {Math.round(scoreWeights.itae * 100)}%，超调{" "}
            {Math.round(scoreWeights.overshoot * 100)}%，调节时间{" "}
            {Math.round(scoreWeights.settlingTime * 100)}%，稳态误差{" "}
            {Math.round(scoreWeights.steadyError * 100)}%，控制抖动{" "}
            {Math.round(scoreWeights.controlRipple * 100)}%。
          </p>
          <div className="identification-grid">
            <div className="metric-card">
              <span>优化说明</span>
              <strong>{optimizationMessage}</strong>
            </div>
            <div className="metric-card">
              <span>当前迭代</span>
              <strong>{optimization.activeTask === "optimization" ? optimization.round : "--"}</strong>
            </div>
            <div className="metric-card">
              <span>优化策略</span>
              <strong>{strategyLabel}</strong>
            </div>
            <div className="metric-card">
              <span>评分模板</span>
              <strong>{scoreProfileLabel}</strong>
            </div>
            <div className="metric-card">
              <span>{baselineLabel}</span>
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
              disabled={
                !connected || control.mode !== "closed" || optimizationBusy(optimization.status)
              }
            >
              {optimizationRunningNow ? "优化中..." : optimizeButtonLabel}
            </button>
            <button
              className="secondary-button"
              onClick={onStopClosedLoopOptimization}
              disabled={!optimizationRunningNow}
            >
              停止优化
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
