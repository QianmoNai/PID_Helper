import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { buildChartSeries, didSampleWindowChange } from "@shared/chart-series";
import {
  CHART_REFRESH_INTERVAL_MS,
  CHART_RENDER_MAX_POINTS,
  SAMPLE_WINDOW_MAX_AGE_MS,
  SAMPLE_WINDOW_MAX_POINTS
} from "@shared/constants";
import { RollingSampleBuffer } from "@shared/rolling-buffer";
import type {
  ApplicationMode,
  ConnectionSnapshot,
  ParsedSample,
  ParserStats
} from "@shared/types";

const defaultParserStats: ParserStats = {
  validFrames: 0,
  anomalyCount: 0,
  truncatedFrames: 0,
  discardedBytes: 0
};

const defaultConnection: ConnectionSnapshot = {
  state: "disconnected",
  message: "尚未连接串口",
  writable: false
};

const formatTime = (timestamp?: number): string =>
  timestamp ? new Date(timestamp).toLocaleTimeString("zh-CN", { hour12: false }) : "--:--:--";

export const ChartWindow = () => {
  const [applicationMode, setApplicationMode] = useState<ApplicationMode>("speed-loop");
  const [connection, setConnection] = useState<ConnectionSnapshot>(defaultConnection);
  const [parserStats, setParserStats] = useState<ParserStats>(defaultParserStats);
  const [samples, setSamples] = useState<ParsedSample[]>([]);
  const [latestSample, setLatestSample] = useState<ParsedSample | undefined>();
  const bufferRef = useRef(
    new RollingSampleBuffer({
      maxPoints: SAMPLE_WINDOW_MAX_POINTS,
      maxAgeMs: SAMPLE_WINDOW_MAX_AGE_MS
    })
  );
  const latestSampleRef = useRef<ParsedSample | undefined>();

  useEffect(() => {
    let mounted = true;

    const flushBufferedSamples = () => {
      const snapshot = bufferRef.current.snapshot();
      setSamples((current) => (didSampleWindowChange(current, snapshot) ? snapshot : current));
      setLatestSample((current) =>
        current?.receivedAt === latestSampleRef.current?.receivedAt ? current : latestSampleRef.current
      );
    };

    void Promise.all([
      window.pidApi.getSettings(),
      window.pidApi.getConnectionSnapshot()
    ]).then(([settings, snapshot]) => {
      if (!mounted) {
        return;
      }
      setApplicationMode(settings.applicationMode ?? "speed-loop");
      setConnection(snapshot);
    });

    const unsubscribeConnection = window.pidApi.onConnection((snapshot) => {
      setConnection(snapshot);
      if (snapshot.state === "disconnected") {
        bufferRef.current.clear();
        latestSampleRef.current = undefined;
        setSamples([]);
        setLatestSample(undefined);
      }
    });
    const unsubscribeParserStats = window.pidApi.onParserStats((stats) => {
      setParserStats(stats);
    });
    const unsubscribeSample = window.pidApi.onSample((sample) => {
      latestSampleRef.current = sample;
      bufferRef.current.append(sample);
    });
    const renderTimer = window.setInterval(flushBufferedSamples, CHART_REFRESH_INTERVAL_MS);
    flushBufferedSamples();

    return () => {
      mounted = false;
      window.clearInterval(renderTimer);
      unsubscribeConnection();
      unsubscribeParserStats();
      unsubscribeSample();
    };
  }, []);

  const targetLabel = applicationMode === "speed-loop" ? "速度目标值" : "位置目标值";
  const actualLabel = applicationMode === "speed-loop" ? "速度实际值" : "位置实际值";
  const chartTitle = `${targetLabel} / ${actualLabel} / 输入 / 误差`;
  const emptyHint =
    applicationMode === "speed-loop"
      ? "打开串口后，这里会持续显示最近 30 秒速度环窗口。"
      : "打开串口后，这里会持续显示最近 30 秒位置环窗口。";
  const deferredSamples = useDeferredValue(samples);

  const chartData = useMemo(
    () => buildChartSeries(deferredSamples),
    [deferredSamples]
  );

  return (
    <main className="trace-shell">
      <section className="trace-toolbar-panel">
        <div className="trace-toolbar-main">
          <div>
            <p className="trace-title">窗口显示</p>
            <p className="trace-subtitle">{chartTitle}</p>
          </div>

          <div className="trace-toolbar-actions">
            <span className="trace-inline-stat">连接 {connection.state}</span>
            <span className="trace-inline-stat">
              最新采样 {formatTime(latestSample?.receivedAt)}
            </span>
            <span className="trace-inline-stat">
              窗口 {samples.length} 帧 / 图上 {chartData.length} 点 / 30s
            </span>
            <span className="trace-inline-stat">可视化上限 {CHART_RENDER_MAX_POINTS} 点</span>
          </div>
        </div>
      </section>

      <section className="trace-panel chart-window-panel">
        <div className="chart-summary chart-window-summary">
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

        <div className="chart-window-area">
          {chartData.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData}>
                <XAxis
                  type="number"
                  dataKey="timestamp"
                  domain={["dataMin", "dataMax"]}
                  minTickGap={36}
                  stroke="#6d5f52"
                  tickFormatter={formatTime}
                />
                <YAxis stroke="#6d5f52" width={54} />
                <Tooltip labelFormatter={(value) => formatTime(Number(value))} />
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
      </section>
    </main>
  );
};
