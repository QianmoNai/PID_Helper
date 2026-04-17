import { useEffect } from "react";
import { ConnectionPanel } from "@renderer/components/ConnectionPanel";
import { DataStreamWindow } from "@renderer/components/DataStreamWindow";
import { PidEditor } from "@renderer/components/PidEditor";
import { RealtimeChart } from "@renderer/components/RealtimeChart";
import { StatusBanner } from "@renderer/components/StatusBanner";
import { selectPidDirty, useSessionStore } from "@renderer/state/session-store";

export const App = () => {
  const view = new URLSearchParams(window.location.search).get("view");

  if (view === "trace") {
    return <DataStreamWindow />;
  }

  const {
    bootstrapped,
    bootstrapError,
    ports,
    connectionConfig,
    connection,
    parserStats,
    latestSample,
    displayedSamples,
    pidSession,
    statusHint,
    bootstrap,
    refreshPorts,
    openTraceWindow,
    setConnectionField,
    openConnection,
    closeConnection,
    reconnect,
    setDraftField,
    restoreApplied,
    sendDraft
  } = useSessionStore();

  const dirty = useSessionStore(selectPidDirty);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  if (!bootstrapped) {
    return (
      <main className="app-shell">
        <StatusBanner
          title="正在初始化调试助手"
          description="正在读取最近使用的串口参数和已生效 PID 值。"
        />
      </main>
    );
  }

  return (
    <main className="app-shell">
      <StatusBanner
        title="PID 串口调参助手"
        description={bootstrapError ?? statusHint}
      />

      <div className="workspace-grid">
        <ConnectionPanel
          ports={ports}
          config={connectionConfig}
          connection={connection}
          onRefreshPorts={refreshPorts}
          onOpenTraceWindow={openTraceWindow}
          onChangeField={setConnectionField}
          onOpen={openConnection}
          onClose={closeConnection}
          onReconnect={reconnect}
        />

        <RealtimeChart
          connection={connection}
          samples={displayedSamples}
          parserStats={parserStats}
          latestSample={latestSample}
        />

        <PidEditor
          session={pidSession}
          connected={connection.writable}
          dirty={dirty}
          onSetDraft={setDraftField}
          onRestore={restoreApplied}
          onSend={sendDraft}
        />
      </div>
    </main>
  );
};
