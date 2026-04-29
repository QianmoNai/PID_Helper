import { useEffect, useRef, useState } from "react";
import type {
  ApplicationMode,
  ControlMode,
  IdentificationSession,
  OptimizationConfig,
  OptimizationScoreWeights,
  OptimizationStagedTuningPercentages,
  OptimizationSession
} from "@shared/types";
import {
  MICRO_ADJUSTMENT_PERCENT_MAX,
  MICRO_ADJUSTMENT_PERCENT_MIN,
  STAGED_TUNING_PERCENTAGE_MAX,
  STAGED_TUNING_PERCENTAGE_MIN,
  getOptimizationScoreProfileDescription,
  getOptimizationScoreProfileLabel,
  getOptimizationScoreWeights,
  getOptimizationStrategyDescription,
  getOptimizationStrategyLabel,
  listOptimizationScoreProfiles,
  listOptimizationStrategies,
  rebalanceCustomOptimizationScoreWeights
} from "@shared/pid-optimizer";
import { formatFloatValue } from "@shared/float-utils";
import { POSITION_ANGLE_MAX, POSITION_ANGLE_MIN } from "@shared/constants";

interface IdentificationPrepPanelProps {
  applicationMode: ApplicationMode;
  connected: boolean;
  controlMode: ControlMode;
  autoIdentificationCaptureMs: number;
  identification: IdentificationSession;
  optimization: OptimizationSession;
  onSetAutoIdentificationCaptureMs(value: number): void;
  onSetOptimizationField<K extends keyof OptimizationConfig>(
    field: K,
    value: OptimizationConfig[K]
  ): void;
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

const formatPidTriplet = (pid: { p: number; i: number; d: number }): string =>
  `${formatFloatValue(pid.p)} / ${formatFloatValue(pid.i)} / ${formatFloatValue(pid.d)}`;

const scoreWeightFields: Array<{
  field: keyof OptimizationScoreWeights;
  label: string;
  description: string;
}> = [
  {
    field: "itae",
    label: "ITAE",
    description: "误差随时间累积的惩罚，越高越倾向于快速消除全程误差。"
  },
  {
    field: "overshoot",
    label: "超调",
    description: "实际值超过目标值的幅度，越高越抑制冲过目标和来回摆动。"
  },
  {
    field: "settlingTime",
    label: "调节时间",
    description: "到达并保持在目标附近所需时间，越高越偏向更快稳定。"
  },
  {
    field: "steadyError",
    label: "稳态误差",
    description: "响应末端实际值与目标值的偏差，越高越优先消除静差。"
  },
  {
    field: "controlRipple",
    label: "控制抖动",
    description: "控制输入或输出的波动程度，越高越偏向输出平滑、减少电机抖动。"
  }
];

const stagedTuningFields: Array<{
  field: keyof OptimizationStagedTuningPercentages;
  label: string;
}> = [
  { field: "p", label: "P 阶段" },
  { field: "i", label: "I 阶段" },
  { field: "d", label: "D 阶段" }
];

const stagedTuningPercentLabels = ["小幅", "中幅", "大幅"];

const formatNormalizedWeight = (value: number): string =>
  `${Math.round(value * 100)}%`;

const formatWeightPercent = (value: number): string =>
  `${Number(value.toFixed(1)).toString()}%`;

const isIncompleteNumberInput = (value: string): boolean => {
  const trimmed = value.trim();
  return (
    trimmed === "" ||
    trimmed === "-" ||
    trimmed === "+" ||
    trimmed === "." ||
    trimmed === "-." ||
    trimmed === "+."
  );
};

const formatNumberInputValue = (value: number): string =>
  Number.isFinite(value) ? formatFloatValue(value) : "";

interface DraftNumberInputProps {
  value: number;
  step: string;
  min?: number;
  max?: number;
  onCommit(value: number): void;
}

const DraftNumberInput = ({
  value,
  step,
  min,
  max,
  onCommit
}: DraftNumberInputProps) => {
  const [draftValue, setDraftValue] = useState(() => formatNumberInputValue(value));
  const lastValueRef = useRef(value);

  useEffect(() => {
    if (lastValueRef.current !== value) {
      lastValueRef.current = value;
      setDraftValue(formatNumberInputValue(value));
    }
  }, [value]);

  const commitDraft = (nextDraft: string, clamp = false): void => {
    setDraftValue(nextDraft);
    if (isIncompleteNumberInput(nextDraft)) {
      if (clamp) {
        setDraftValue(formatNumberInputValue(value));
      }
      return;
    }

    const parsed = Number(nextDraft);
    if (!Number.isFinite(parsed)) {
      if (clamp) {
        setDraftValue(formatNumberInputValue(value));
      }
      return;
    }

    const nextValue = clamp
      ? Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed))
      : parsed;
    onCommit(nextValue);
    if (clamp && nextValue !== parsed) {
      setDraftValue(formatNumberInputValue(nextValue));
    }
  };

  return (
    <input
      className="number-input"
      type="number"
      step={step}
      min={min}
      max={max}
      value={draftValue}
      onChange={(event) => commitDraft(event.target.value)}
      onBlur={() => commitDraft(draftValue, true)}
    />
  );
};

const maxPositionStepDelta = (targetSetpoint: number): number =>
  Math.max(
    0,
    Math.min(targetSetpoint - POSITION_ANGLE_MIN, POSITION_ANGLE_MAX - targetSetpoint)
  );

export const IdentificationPrepPanel = ({
  applicationMode,
  connected,
  controlMode,
  autoIdentificationCaptureMs,
  identification,
  optimization,
  onSetAutoIdentificationCaptureMs,
  onSetOptimizationField,
  onRunAutoIdentification,
  onRunClosedLoopStepTest,
  onRunClosedLoopOptimization,
  onStopClosedLoopOptimization
}: IdentificationPrepPanelProps) => {
  const scoreProfileOptions = listOptimizationScoreProfiles();
  const visibleScoreProfileOptions = optimization.config.advancedOptionsVisible
    ? scoreProfileOptions
    : scoreProfileOptions.filter((option) => option.value !== "custom");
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
  const scoreWeights = getOptimizationScoreWeights(
    optimization.config.scoreProfile,
    optimization.config.customScoreWeights
  );
  const isPositionLoop = applicationMode === "position-loop";
  const positionStepDeltaMax = maxPositionStepDelta(
    optimization.config.targetSetpoint
  );
  const normalizedCustomScoreWeights = getOptimizationScoreWeights(
    "custom",
    optimization.config.customScoreWeights
  );
  const handleCustomWeightChange = (
    field: keyof OptimizationScoreWeights,
    value: number
  ): void => {
    onSetOptimizationField(
      "customScoreWeights",
      rebalanceCustomOptimizationScoreWeights(
        optimization.config.customScoreWeights,
        field,
        value
      )
    );
  };
  const handleStagedTuningPercentChange = (
    field: keyof OptimizationStagedTuningPercentages,
    index: number,
    value: number
  ): void => {
    const currentValues = optimization.config.stagedTuningPercentages[field] ?? [];
    const nextValues = [...currentValues];
    nextValues[index] = value;
    onSetOptimizationField("stagedTuningPercentages", {
      ...optimization.config.stagedTuningPercentages,
      [field]: nextValues
    });
  };
  const applicationModeSummary =
    "当前所有自动辨识和闭环自动优化，都按单回路速度环调节语境展示。";
  const identificationHint =
    "一键自动辨识会按速度环分阶段执行：先用纯 P 找到合适的 P，再让 I 从 0 开始小步增加，最后让 D 从 0 开始细调，三段都只围绕当前速度目标 SP 做轻量观测。";
  const optimizationHint =
    applicationMode === "speed-loop"
      ? "速度目标值 SP 表示自动优化时重点考察的中心目标值；目标值正负变化范围表示会围绕该中心目标值向下、向上各偏移多少，形成三位置测试点。阶跃响应测试会按 SP -> 负偏位置 -> 目标位置 -> 正偏位置 -> 目标位置 的四段路径执行。"
      : `位置目标角度 SP 表示自动优化时重点考察的中心角度，允许范围为 ${POSITION_ANGLE_MIN}° ~ ${POSITION_ANGLE_MAX}°；角度正负变化范围会围绕该中心位置形成三位置测试点，所有测试点都会限制在该角度范围内。`;
  const optimizationTitle =
    applicationMode === "speed-loop" ? "速度环闭环自动优化" : "位置环闭环自动优化";
  const targetSetpointLabel =
    applicationMode === "speed-loop" ? "速度目标值 SP" : "位置目标角度 SP (°)";
  const targetRangeLabel =
    applicationMode === "speed-loop" ? "目标值正负变化范围" : "位置角度正负变化范围 (°)";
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
    "速度环自动辨识会使用这里设置的速度目标 SP；采样时长会作为每个阶段单次观测的参考上限，流程按 P -> I -> D 执行。";

  return (
    <section className="panel identification-panel">
      {!isPositionLoop ? (
        <>
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Identification Prep</p>
              <h2>自动辨识</h2>
            </div>
            <div className={`send-pill status-${identification.status === "failed" ? "failed" : identification.status === "running" || identification.status === "preparing" || identification.status === "analyzing" ? "sending" : "success"}`}>
              {identification.status.toUpperCase()}
            </div>
          </div>

          <div className="identification-grid">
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
              <span>{targetSetpointLabel}</span>
              <DraftNumberInput
                step="0.1"
                value={optimization.config.targetSetpoint}
                onCommit={(value) => onSetOptimizationField("targetSetpoint", value)}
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
                <strong>{formatPidTriplet(identification.result.recommendedPid)}</strong>
              </div>
              {identification.result.pureP ? (
                <>
                  <div className="metric-card">
                    <span>目标 SP</span>
                    <strong>{formatFloatValue(identification.result.pureP.targetSetpoint)}</strong>
                  </div>
                  <div className="metric-card">
                    <span>纯 P 静差</span>
                    <strong>
                      {identification.result.pureP.steadyErrorPercent.toFixed(1)}%
                    </strong>
                  </div>
                  <div className="metric-card">
                    <span>稳态实际值</span>
                    <strong>{formatFloatValue(identification.result.pureP.steadyActual)}</strong>
                  </div>
                  <div className="metric-card">
                    <span>纯 P / 测试次数</span>
                    <strong>
                      {formatFloatValue(identification.result.pureP.selectedP)} /{" "}
                      {identification.result.pureP.trialCount}
                    </strong>
                  </div>
                  {identification.result.stagedSpeedLoop ? (
                    <>
                      <div className="metric-card">
                        <span>I 阶段 / 静差</span>
                        <strong>
                          {formatFloatValue(identification.result.stagedSpeedLoop.iStage.selectedI)} /{" "}
                          {identification.result.stagedSpeedLoop.iStage.steadyErrorPercent.toFixed(1)}%
                        </strong>
                      </div>
                      <div className="metric-card">
                        <span>D 阶段 / 超调</span>
                        <strong>
                          {formatFloatValue(identification.result.stagedSpeedLoop.dStage.selectedD)} /{" "}
                          {identification.result.stagedSpeedLoop.dStage.overshootPercent.toFixed(1)}%
                        </strong>
                      </div>
                      <div className="metric-card">
                        <span>总测试次数</span>
                        <strong>{identification.result.stagedSpeedLoop.totalTrialCount}</strong>
                      </div>
                    </>
                  ) : null}
                </>
              ) : (
                <>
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
                      {identification.result.deadTimeMs}ms /{" "}
                      {identification.result.timeConstantMs}ms
                    </strong>
                  </div>
                </>
              )}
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
          </div>
        </>
      ) : null}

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
                <strong>{formatPidTriplet(optimization.stepTest.pid)}</strong>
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
              <DraftNumberInput
                step="0.1"
                min={isPositionLoop ? POSITION_ANGLE_MIN : undefined}
                max={isPositionLoop ? POSITION_ANGLE_MAX : undefined}
                value={optimization.config.targetSetpoint}
                onCommit={(value) => onSetOptimizationField("targetSetpoint", value)}
              />
            </label>

            <label className="field">
              <span>{targetRangeLabel}</span>
              <DraftNumberInput
                step="0.1"
                min={0.1}
                max={isPositionLoop ? positionStepDeltaMax : undefined}
                value={optimization.config.maxStepDelta}
                onCommit={(value) => onSetOptimizationField("maxStepDelta", value)}
              />
            </label>
          </div>

          <div className="button-row">
            <button
              className="primary-button"
              onClick={() => void onRunClosedLoopStepTest()}
              disabled={
                !connected || controlMode !== "closed" || optimizationBusy(optimization.status)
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
                {visibleScoreProfileOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            {optimization.config.strategy === "pso" ? (
              <>
                <label className="field">
                  <span>PSO 粒子数量</span>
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
                  <span>PSO 最大迭代数</span>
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
              </>
            ) : null}

            <div className="field">
              <span>高级选项</span>
              <button
                type="button"
                className={`toggle-switch ${
                  optimization.config.advancedOptionsVisible ? "toggle-on" : ""
                }`}
                aria-pressed={optimization.config.advancedOptionsVisible}
                onClick={() =>
                  onSetOptimizationField(
                    "advancedOptionsVisible",
                    !optimization.config.advancedOptionsVisible
                  )
                }
              >
                <span className="toggle-knob" />
                <strong>
                  {optimization.config.advancedOptionsVisible ? "已开启" : "已关闭"}
                </strong>
              </button>
            </div>
          </div>

          {optimization.config.advancedOptionsVisible ? (
            <>
              <div className="custom-weight-panel">
                <div className="custom-weight-heading">
                  <strong>自定义评分权重</strong>
                  <span>
                    滑块按百分比保存，评分模板选择“自定义权重”时生效。
                  </span>
                </div>
                <div className="weight-slider-grid">
                  {scoreWeightFields.map(({ field, label }) => (
                    <label key={field} className="weight-slider-row">
                      <span>{label}</span>
                      <input
                        className="range-input"
                        type="range"
                        min={0}
                        max={100}
                        step={0.1}
                        value={optimization.config.customScoreWeights[field]}
                        onChange={(event) =>
                          handleCustomWeightChange(field, Number(event.target.value))
                        }
                      />
                      <strong>
                        {formatWeightPercent(optimization.config.customScoreWeights[field])}
                      </strong>
                    </label>
                  ))}
                </div>
                <dl className="weight-description-list">
                  {scoreWeightFields.map(({ field, label, description }) => (
                    <div key={`${field}-description`}>
                      <dt>{label}</dt>
                      <dd>{description}</dd>
                    </div>
                  ))}
                </dl>
                <p className="inline-hint">
                  合计 100%；实际评分权重：ITAE{" "}
                  {formatNormalizedWeight(normalizedCustomScoreWeights.itae)}，超调{" "}
                  {formatNormalizedWeight(normalizedCustomScoreWeights.overshoot)}
                  ，调节时间{" "}
                  {formatNormalizedWeight(normalizedCustomScoreWeights.settlingTime)}
                  ，稳态误差{" "}
                  {formatNormalizedWeight(normalizedCustomScoreWeights.steadyError)}
                  ，控制抖动{" "}
                  {formatNormalizedWeight(normalizedCustomScoreWeights.controlRipple)}。
                </p>
              </div>

              <div className="custom-weight-panel staged-tuning-panel">
                <div className="custom-weight-heading">
                  <strong>分阶段整定候选设置</strong>
                  <span>
                    仅分阶段整定生效；每个百分比会自动生成正负两组测试。
                  </span>
                </div>
                <div className="staged-tuning-grid">
                  {stagedTuningFields.map(({ field, label }) => (
                    <div key={field} className="staged-tuning-row">
                      <strong>{label}</strong>
                      {stagedTuningPercentLabels.map((percentLabel, index) => (
                        <label
                          key={`${field}-${percentLabel}`}
                          className="staged-percent-field"
                        >
                          <span>{percentLabel}</span>
                          <input
                            className="number-input"
                            type="number"
                            step={0.1}
                            min={STAGED_TUNING_PERCENTAGE_MIN}
                            max={STAGED_TUNING_PERCENTAGE_MAX}
                            value={
                              optimization.config.stagedTuningPercentages[field][index]
                            }
                            onChange={(event) =>
                              handleStagedTuningPercentChange(
                                field,
                                index,
                                Number(event.target.value)
                              )
                            }
                          />
                        </label>
                      ))}
                    </div>
                  ))}
                </div>
                <label className="field micro-adjustment-field">
                  <span>小范围微调变化百分比</span>
                  <input
                    className="number-input"
                    type="number"
                    step={0.1}
                    min={MICRO_ADJUSTMENT_PERCENT_MIN}
                    max={MICRO_ADJUSTMENT_PERCENT_MAX}
                    value={optimization.config.microAdjustmentPercent}
                    onChange={(event) =>
                      onSetOptimizationField(
                        "microAdjustmentPercent",
                        Number(event.target.value)
                      )
                    }
                  />
                </label>
                <p className="inline-hint">
                  P/I/D 阶段会按 -大 / -中 / -小 / +小 / +中 / +大 的顺序生成
                  6 个候选；小范围微调会对 P、I、D 分别生成 ±
                  {formatWeightPercent(optimization.config.microAdjustmentPercent)}
                  的最终细调候选。
                </p>
              </div>
            </>
          ) : null}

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
                <strong>{formatPidTriplet(optimization.result.bestPid)}</strong>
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
                <strong>{formatPidTriplet(optimization.latestTrial.pid)}</strong>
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
                !connected || controlMode !== "closed" || optimizationBusy(optimization.status)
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
