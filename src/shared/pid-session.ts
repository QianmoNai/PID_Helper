import type {
  DeliveryTransport,
  PidSessionState,
  PidSendState,
  PidValues
} from "@shared/types";

export class PidDeliveryError extends Error {
  constructor(
    public readonly code: "unavailable" | "write_failed" | "timeout",
    message: string
  ) {
    super(message);
    this.name = "PidDeliveryError";
  }
}

export const defaultPidValues = (): PidValues => ({
  p: 0,
  i: 0,
  d: 0
});

export const createPidSessionState = (
  appliedPid?: PidValues
): PidSessionState => {
  const baseline = appliedPid ?? defaultPidValues();
  return {
    draftPid: { ...baseline },
    appliedPid: { ...baseline },
    sendState: {
      status: "idle",
      message: "等待发送"
    }
  };
};

export const updateDraftPid = (
  state: PidSessionState,
  field: keyof PidValues,
  value: number
): PidSessionState => ({
  ...state,
  draftPid: {
    ...state.draftPid,
    [field]: value
  },
  sendState: {
    status: "idle",
    message: "草稿已更新"
  }
});

export const replaceDraftPid = (
  state: PidSessionState,
  nextDraft: PidValues,
  message = "草稿已更新"
): PidSessionState => ({
  ...state,
  draftPid: { ...nextDraft },
  sendState: {
    status: "idle",
    message
  }
});

export const restoreAppliedPid = (state: PidSessionState): PidSessionState => ({
  ...state,
  draftPid: { ...state.appliedPid },
  sendState: {
    status: "idle",
    message: "已恢复到最近生效值"
  }
});

export const createSendingState = (): PidSendState => ({
  status: "sending",
  message: "参数发送中..."
});

export const sendDraftPid = async (
  state: PidSessionState,
  transport: DeliveryTransport
): Promise<PidSessionState> => {
  if (!transport.writable) {
    return {
      ...state,
      sendState: {
        status: "failed",
        message: "串口未连接，无法发送"
      }
    };
  }

  const sendingState: PidSessionState = {
    ...state,
    sendState: createSendingState()
  };

  try {
    const result = await transport.write(sendingState.draftPid);
    return {
      ...sendingState,
      appliedPid: { ...sendingState.draftPid },
      sendState: {
        status: "success",
        message: result.message,
        updatedAt: result.acknowledgedAt ?? Date.now()
      }
    };
  } catch (error) {
    if (error instanceof PidDeliveryError) {
      return {
        ...sendingState,
        sendState: {
          status: "failed",
          message: error.message,
          updatedAt: Date.now()
        }
      };
    }

    const fallbackMessage =
      error instanceof Error ? error.message : "未知发送错误";
    return {
      ...sendingState,
      sendState: {
        status: "failed",
        message: fallbackMessage,
        updatedAt: Date.now()
      }
    };
  }
};
