import { useEffect, useRef, useState } from "react";
import type { LogFileSnapshot } from "@shared/types";

const REFRESH_INTERVAL_MS = 1_500;

const formatTimestamp = (timestamp?: number): string =>
  typeof timestamp === "number" && Number.isFinite(timestamp)
    ? new Date(timestamp).toLocaleString("zh-CN", {
        hour12: false
      })
    : "--";

const emptySnapshot: LogFileSnapshot = {
  filePath: "",
  content: "",
  byteLength: 0,
  lineCount: 0,
  updatedAt: undefined
};

export const LogWindow = () => {
  const [snapshot, setSnapshot] = useState<LogFileSnapshot>(emptySnapshot);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [error, setError] = useState<string | undefined>();
  const contentRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    let mounted = true;

    const loadSnapshot = async () => {
      try {
        const nextSnapshot = await window.pidApi.getLogSnapshot();
        if (!mounted) {
          return;
        }
        setSnapshot(nextSnapshot);
        setError(undefined);
      } catch (nextError) {
        if (!mounted) {
          return;
        }
        setError(nextError instanceof Error ? nextError.message : "读取日志失败");
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    };

    void loadSnapshot();

    const timer = window.setInterval(() => {
      if (autoRefresh) {
        void loadSnapshot();
      }
    }, REFRESH_INTERVAL_MS);

    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [autoRefresh]);

  useEffect(() => {
    if (autoScroll && contentRef.current) {
      contentRef.current.scrollTop = contentRef.current.scrollHeight;
    }
  }, [autoScroll, snapshot.content]);

  return (
    <main className="trace-shell">
      <section className="trace-toolbar-panel">
        <div className="trace-toolbar-main">
          <div>
            <p className="trace-title">日志详情</p>
            <p className="trace-subtitle">
              这里展示应用运行日志，会按固定间隔自动刷新，方便直接查看报错和运行轨迹。
            </p>
          </div>

          <div className="trace-toolbar-actions">
            <span className="trace-inline-stat">行数 {snapshot.lineCount}</span>
            <span className="trace-inline-stat">大小 {snapshot.byteLength} bytes</span>
            <button
              className="ghost-button"
              onClick={() => {
                setLoading(true);
                void window.pidApi
                  .getLogSnapshot()
                  .then((nextSnapshot) => {
                    setSnapshot(nextSnapshot);
                    setError(undefined);
                  })
                  .catch((nextError: unknown) => {
                    setError(
                      nextError instanceof Error ? nextError.message : "读取日志失败"
                    );
                  })
                  .finally(() => setLoading(false));
              }}
            >
              立即刷新
            </button>
            <button className="ghost-button" onClick={() => setAutoRefresh((value) => !value)}>
              {autoRefresh ? "自动刷新: 开" : "自动刷新: 关"}
            </button>
            <button className="ghost-button" onClick={() => setAutoScroll((value) => !value)}>
              {autoScroll ? "自动滚动: 开" : "自动滚动: 关"}
            </button>
          </div>
        </div>

        <div className="log-meta-grid">
          <span className="trace-inline-stat">文件 {snapshot.filePath || "--"}</span>
          <span className="trace-inline-stat">更新时间 {formatTimestamp(snapshot.updatedAt)}</span>
          <span className="trace-inline-stat">{loading ? "日志读取中..." : "日志已同步"}</span>
        </div>
      </section>

      <section className="trace-panel">
        {error ? (
          <div className="trace-empty">
            <p>读取日志失败。</p>
            <span>{error}</span>
          </div>
        ) : snapshot.content.length === 0 ? (
          <div className="trace-empty">
            <p>当前还没有日志内容。</p>
            <span>执行串口连接、调参或异常处理后，这里会逐步出现记录。</span>
          </div>
        ) : (
          <pre className="log-block" ref={contentRef}>
            {snapshot.content}
          </pre>
        )}
      </section>
    </main>
  );
};
