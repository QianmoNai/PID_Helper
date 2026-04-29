import { useEffect } from "react";
import { ChartWindow } from "@renderer/components/ChartWindow";
import { ConnectionPanel } from "@renderer/components/ConnectionPanel";
import { DataStreamWindow } from "@renderer/components/DataStreamWindow";
import { IdentificationPrepPanel } from "@renderer/components/IdentificationPrepPanel";
import { LogWindow } from "@renderer/components/LogWindow";
import { OpenLoopControlPanel } from "@renderer/components/OpenLoopControlPanel";
import { PidEditor } from "@renderer/components/PidEditor";
import { RealtimeChart } from "@renderer/components/RealtimeChart";
import { StatusBanner } from "@renderer/components/StatusBanner";
import { useSessionStore } from "@renderer/state/session-store";

export const App = () => {
  const view = new URLSearchParams(window.location.search).get("view");

  if (view === "trace") {
    return <DataStreamWindow />;
  }

  if (view === "chart") {
    return <ChartWindow />;
  }

  if (view === "logs") {
    return <LogWindow />;
  }

  const {
    bootstrapped,
    bootstrapError,
    applicationMode,
    ports,
    connectionConfig,
    connection,
    control,
    openLoopDraft,
    autoIdentificationCaptureMs,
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
    openChartWindow,
    openTraceWindow,
    openLogWindow,
    setOpenLoopDraft,
    setAutoIdentificationCaptureMs,
    enterOpenLoop,
    applyOpenLoopOutput,
    stopOpenLoopOutput,
    restoreClosedLoop,
    runAutoIdentification,
    runClosedLoopStepTest,
    setOptimizationField,
    runClosedLoopOptimization,
    stopClosedLoopOptimization,
    setApplicationMode,
    setConnectionField,
    openConnection,
    closeConnection,
    reconnect,
    setDraftField,
    sendDraft,
    sendSetpoint
  } = useSessionStore();

  const applicationModeLabel =
    applicationMode === "speed-loop" ? "速度环" : "位置环";
  const bannerTitle = `PID 串口调参助手 · ${applicationModeLabel}`;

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
        title={bannerTitle}
        description={bootstrapError ?? statusHint}
      />

      <div className="workspace-grid">
        <ConnectionPanel
          ports={ports}
          config={connectionConfig}
          connection={connection}
          onRefreshPorts={refreshPorts}
          onOpenTraceWindow={openTraceWindow}
          onOpenLogWindow={openLogWindow}
          onChangeField={setConnectionField}
          onOpen={openConnection}
          onClose={closeConnection}
          onReconnect={reconnect}
        />

        <RealtimeChart
          applicationMode={applicationMode}
          connection={connection}
          samples={displayedSamples}
          parserStats={parserStats}
          latestSample={latestSample}
          onOpenChartWindow={openChartWindow}
        />

        <OpenLoopControlPanel
          applicationMode={applicationMode}
          connected={connection.writable}
          control={control}
          draftOutput={openLoopDraft}
          identification={identification}
          onSetDraftOutput={setOpenLoopDraft}
          onEnterOpenLoop={enterOpenLoop}
          onApplyOutput={applyOpenLoopOutput}
          onStopOutput={stopOpenLoopOutput}
          onRestoreClosedLoop={restoreClosedLoop}
        />

        <PidEditor
          applicationMode={applicationMode}
          session={pidSession}
          connected={connection.writable}
          controlMode={control.mode}
          latestReportedPid={latestReportedPid}
          latestSetpoint={latestSample?.target}
          onSetApplicationMode={setApplicationMode}
          onSetDraft={setDraftField}
          onSendSetpoint={sendSetpoint}
          onSend={sendDraft}
        />

        <IdentificationPrepPanel
          applicationMode={applicationMode}
          connected={connection.writable}
          controlMode={control.mode}
          autoIdentificationCaptureMs={autoIdentificationCaptureMs}
          identification={identification}
          optimization={optimization}
          onSetAutoIdentificationCaptureMs={setAutoIdentificationCaptureMs}
          onSetOptimizationField={setOptimizationField}
          onRunAutoIdentification={runAutoIdentification}
          onRunClosedLoopStepTest={runClosedLoopStepTest}
          onRunClosedLoopOptimization={runClosedLoopOptimization}
          onStopClosedLoopOptimization={stopClosedLoopOptimization}
        />
      </div>
    </main>
  );
};
