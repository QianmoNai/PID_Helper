import { useEffect, useMemo, useRef, useState } from "react";
import type { SerialTraceEntry } from "@shared/types";

const formatTimestamp = (timestamp: number): string =>
  new Date(timestamp).toLocaleTimeString("zh-CN", {
    hour12: false,
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3
  });

export const DataStreamWindow = () => {
  const [entries, setEntries] = useState<SerialTraceEntry[]>([]);
  const [autoScroll, setAutoScroll] = useState(true);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let mounted = true;

    void window.pidApi.getTraceHistory().then((history) => {
      if (mounted) {
        setEntries(history);
      }
    });

    const unsubscribeTrace = window.pidApi.onTrace((entry) => {
      setEntries((current) => [...current, entry].slice(-500));
    });

    return () => {
      mounted = false;
      unsubscribeTrace();
    };
  }, []);

  useEffect(() => {
    if (autoScroll && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [autoScroll, entries]);

  const summary = useMemo(() => {
    const rxCount = entries.filter((entry) => entry.direction === "rx").length;
    const txCount = entries.length - rxCount;
    return { rxCount, txCount };
  }, [entries]);

  return (
    <main className="trace-shell">
      <section className="trace-toolbar-panel">
        <div className="trace-toolbar-main">
          <div>
            <p className="trace-title">数据流详情</p>
            <p className="trace-subtitle">
              这里会显示已经解析完成的 TX 控制命令，以及 RX 反馈数据 / 回应数据。下方第二行仍保留原始 HEX 方便联调。
            </p>
          </div>

          <div className="trace-toolbar-actions">
            <span className="trace-inline-stat">总条数 {entries.length}</span>
            <span className="trace-inline-stat">
              RX / TX {summary.rxCount} / {summary.txCount}
            </span>
            <button className="ghost-button" onClick={() => setEntries([])}>
              清空视图
            </button>
            <button className="ghost-button" onClick={() => setAutoScroll((value) => !value)}>
              {autoScroll ? "自动滚动: 开" : "自动滚动: 关"}
            </button>
          </div>
        </div>
      </section>

      <section className="trace-panel">
        <div className="trace-list" ref={listRef}>
          {entries.length === 0 ? (
            <div className="trace-empty">
              <p>当前还没有收发记录。</p>
              <span>打开串口后会显示真实 RX，发送 PID 后会显示真实 TX。</span>
            </div>
          ) : (
            entries.map((entry) => (
              <article key={entry.id} className="trace-entry">
                <div className="trace-entry-header">
                  <div className="trace-meta">
                    <span
                      className={`trace-chip ${
                        entry.direction === "rx" ? "trace-rx" : "trace-tx"
                      }`}
                    >
                      {entry.direction.toUpperCase()}
                    </span>
                    <strong>{entry.label}</strong>
                    <span>{formatTimestamp(entry.recordedAt)}</span>
                  </div>
                  <span className="trace-size">{entry.byteLength} bytes</span>
                </div>

                <pre className="trace-block">{entry.text || "(empty)"}</pre>
                <pre className="trace-block trace-hex">{entry.hex || "(empty)"}</pre>
              </article>
            ))
          )}
        </div>
      </section>
    </main>
  );
};
