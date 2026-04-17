import { useEffect } from "react";
import { ConnectionPanel } from "@renderer/components/ConnectionPanel";
import { DataStreamWindow } from "@renderer/components/DataStreamWindow";
import { IdentificationPrepPanel } from "@renderer/components/IdentificationPrepPanel";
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
    control,
    openLoopDraft,
    identification,
    optimization,
    parserStats,
    latestReportedPid,
    latestSample,
    displayedSamples,
    pidSession,
    statusHint,
    bootstrap,
    refreshPorts,
    openTraceWindow,
    openLogDirectory,
    setOpenLoopDraft,
    enterOpenLoop,
    applyOpenLoopOutput,
    stopOpenLoopOutput,
    restoreClosedLoop,
    runAutoIdentification,
    setOptimizationField,
    runClosedLoopOptimization,
    stopClosedLoopOptimization,
    setConnectionField,
    openConnection,
    closeConnection,
    reconnect,
    setDraftField,
    restoreApplied,
    readLatestReportedPid,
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
          onOpenLogDirectory={openLogDirectory}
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

        <IdentificationPrepPanel
          connected={connection.writable}
          control={control}
          draftOutput={openLoopDraft}
          identification={identification}
          optimization={optimization}
          onSetDraftOutput={setOpenLoopDraft}
          onSetOptimizationField={setOptimizationField}
          onEnterOpenLoop={enterOpenLoop}
          onApplyOutput={applyOpenLoopOutput}
          onStopOutput={stopOpenLoopOutput}
          onRestoreClosedLoop={restoreClosedLoop}
          onRunAutoIdentification={runAutoIdentification}
          onRunClosedLoopOptimization={runClosedLoopOptimization}
          onStopClosedLoopOptimization={stopClosedLoopOptimization}
        />

        <PidEditor
          session={pidSession}
          connected={connection.writable}
          dirty={dirty}
          latestReportedPid={latestReportedPid}
          onSetDraft={setDraftField}
          onRestore={restoreApplied}
          onReadReported={readLatestReportedPid}
          onSend={sendDraft}
        />
      </div>
    </main>
  );
};
