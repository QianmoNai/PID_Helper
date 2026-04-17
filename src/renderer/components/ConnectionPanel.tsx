import type { ChangeEvent } from "react";
import type { ConnectionSnapshot, PortConfig, SerialPortOption } from "@shared/types";

interface ConnectionPanelProps {
  ports: SerialPortOption[];
  config: PortConfig;
  connection: ConnectionSnapshot;
  onRefreshPorts(): Promise<void>;
  onOpenTraceWindow(): Promise<void>;
  onOpenLogDirectory(): Promise<void>;
  onChangeField<K extends keyof PortConfig>(field: K, value: PortConfig[K]): void;
  onOpen(): Promise<void>;
  onClose(): Promise<void>;
  onReconnect(): Promise<void>;
}

const baudRateOptions = [9600, 57600, 115200, 230400];

export const ConnectionPanel = ({
  ports,
  config,
  connection,
  onRefreshPorts,
  onOpenTraceWindow,
  onOpenLogDirectory,
  onChangeField,
  onOpen,
  onClose,
  onReconnect
}: ConnectionPanelProps) => {
  const onNumericSelect =
    <K extends keyof PortConfig>(field: K) =>
    (event: ChangeEvent<HTMLSelectElement>) => {
      const rawValue = Number(event.target.value);
      onChangeField(field, rawValue as PortConfig[K]);
    };

  return (
    <section className="panel panel-connection">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Connection</p>
          <h2>串口连接</h2>
        </div>
        <button className="ghost-button" onClick={() => void onRefreshPorts()}>
          刷新端口
        </button>
      </div>

      <label className="field">
        <span>串口</span>
        <select
          value={config.path}
          onChange={(event) => onChangeField("path", event.target.value)}
        >
          {ports.map((port) => (
            <option key={port.path} value={port.path}>
              {port.friendlyName}
              {port.mock ? " (mock)" : ""}
            </option>
          ))}
        </select>
      </label>

      <div className="field-grid">
        <label className="field">
          <span>波特率</span>
          <select value={config.baudRate} onChange={onNumericSelect("baudRate")}>
            {baudRateOptions.map((baudRate) => (
              <option key={baudRate} value={baudRate}>
                {baudRate}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>数据位</span>
          <select value={config.dataBits} onChange={onNumericSelect("dataBits")}>
            <option value={8}>8</option>
            <option value={7}>7</option>
          </select>
        </label>

        <label className="field">
          <span>停止位</span>
          <select value={config.stopBits} onChange={onNumericSelect("stopBits")}>
            <option value={1}>1</option>
            <option value={2}>2</option>
          </select>
        </label>

        <label className="field">
          <span>校验</span>
          <select
            value={config.parity}
            onChange={(event) =>
              onChangeField("parity", event.target.value as PortConfig["parity"])
            }
          >
            <option value="none">none</option>
            <option value="even">even</option>
            <option value="odd">odd</option>
          </select>
        </label>
      </div>

      <div className="button-row">
        <button
          className="primary-button"
          onClick={() => void onOpen()}
          disabled={connection.state === "connecting" || connection.state === "reconnecting"}
        >
          打开串口
        </button>
        <button
          className="secondary-button"
          onClick={() => void onClose()}
          disabled={connection.state === "disconnected"}
        >
          关闭
        </button>
        <button className="ghost-button" onClick={() => void onReconnect()}>
          重连
        </button>
        <button className="ghost-button" onClick={() => void onOpenTraceWindow()}>
          数据流详情
        </button>
        <button className="ghost-button" onClick={() => void onOpenLogDirectory()}>
          打开日志目录
        </button>
      </div>

      <div className={`connection-state state-${connection.state}`}>
        <span className="state-dot" />
        <div>
          <strong>{connection.state}</strong>
          <p>{connection.message}</p>
        </div>
      </div>
    </section>
  );
};
