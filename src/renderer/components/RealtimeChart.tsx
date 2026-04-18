import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type {
  ApplicationMode,
  ConnectionSnapshot,
  ParsedSample,
  ParserStats
} from "@shared/types";

interface RealtimeChartProps {
  applicationMode: ApplicationMode;
  connection: ConnectionSnapshot;
  samples: ParsedSample[];
  parserStats: ParserStats;
  latestSample?: ParsedSample;
}

const formatTime = (timestamp?: number): string =>
  timestamp ? new Date(timestamp).toLocaleTimeString("zh-CN", { hour12: false }) : "--:--:--";

export const RealtimeChart = ({
  applicationMode,
  connection,
  samples,
  parserStats,
  latestSample
}: RealtimeChartProps) => {
  const targetLabel = applicationMode === "speed-loop" ? "速度目标值" : "位置目标值";
  const actualLabel = applicationMode === "speed-loop" ? "速度实际值" : "位置实际值";
  const chartTitle = `${targetLabel} / ${actualLabel} / 输入 / 误差`;
  const emptyHint =
    applicationMode === "speed-loop"
      ? "打开串口后，图表会以 100ms 固定刷新显示最近 30 秒速度环窗口。"
      : "打开串口后，图表会以 100ms 固定刷新显示最近 30 秒位置环窗口。";
  const inlineHint =
    applicationMode === "speed-loop"
      ? "图表显示速度目标值、速度实际值、输入、误差四条曲线；异常帧仅计数，不会映射为可视化数据。"
      : "图表显示位置目标值、位置实际值、输入、误差四条曲线；异常帧仅计数，不会映射为可视化数据。";

  const chartData = samples.map((sample) => ({
    time: formatTime(sample.receivedAt),
    target: sample.target,
    actual: sample.actual,
    input: sample.input,
    error: sample.error
  }));

  return (
    <section className="panel chart-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Realtime Control Plotting</p>
          <h2>{chartTitle}</h2>
        </div>
        <div className="meta-stack">
          <span>最新采样 {formatTime(latestSample?.receivedAt)}</span>
          <span>最近窗口 {samples.length} 点 / 30s</span>
        </div>
      </div>

      <div className="chart-summary">
        <div className="metric-card">
          <span>连接状态</span>
          <strong>{connection.state}</strong>
        </div>
        <div className="metric-card">
          <span>解析异常</span>
          <strong>{parserStats.anomalyCount}</strong>
        </div>
        <div className="metric-card">
          <span>有效帧</span>
          <strong>{parserStats.validFrames}</strong>
        </div>
        <div className="metric-card">
          <span>残帧</span>
          <strong>{parserStats.truncatedFrames}</strong>
        </div>
      </div>

      <div className="chart-area">
        {chartData.length > 0 ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData}>
              <XAxis dataKey="time" minTickGap={36} stroke="#6d5f52" />
              <YAxis stroke="#6d5f52" width={54} />
              <Tooltip />
              <Line
                type="monotone"
                dataKey="target"
                stroke="#d1495b"
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="actual"
                stroke="#2f7f6d"
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="input"
                stroke="#3a6ea5"
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="error"
                stroke="#b07d2f"
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="chart-empty">
            <p>尚未收到反馈样本。</p>
            <span>{emptyHint}</span>
          </div>
        )}
      </div>

      <p className="inline-hint">{inlineHint}</p>
    </section>
  );
};
