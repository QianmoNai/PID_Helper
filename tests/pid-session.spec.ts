import { describe, expect, it, vi } from "vitest";
import {
  PidDeliveryError,
  createPidSessionState,
  sendDraftPid,
  updateDraftPid
} from "@shared/pid-session";

describe("PID delivery state machine", () => {
  it("fails fast when the serial connection is unavailable", async () => {
    const write = vi.fn();
    const state = updateDraftPid(createPidSessionState(), "p", 1.25);

    const result = await sendDraftPid(state, {
      writable: false,
      write
    });

    expect(write).not.toHaveBeenCalled();
    expect(result.sendState.status).toBe("failed");
    expect(result.sendState.message).toBe("串口未连接，无法发送");
    expect(result.draftPid.p).toBe(1.25);
    expect(result.appliedPid.p).toBe(0);
  });

  it("updates applied values after an acknowledged send", async () => {
    const state = updateDraftPid(
      updateDraftPid(updateDraftPid(createPidSessionState(), "p", 2.5), "i", 0.8),
      "d",
      0.12
    );

    const result = await sendDraftPid(state, {
      writable: true,
      write: vi.fn().mockResolvedValue({
        ok: true,
        message: "设备已确认 PID 参数",
        acknowledgedAt: 99
      })
    });

    expect(result.appliedPid).toEqual(state.draftPid);
    expect(result.sendState.status).toBe("success");
    expect(result.sendState.updatedAt).toBe(99);
  });

  it("preserves draft values when the write fails", async () => {
    const state = updateDraftPid(createPidSessionState(), "i", 0.35);

    const result = await sendDraftPid(state, {
      writable: true,
      write: vi.fn().mockRejectedValue(new Error("串口写入失败"))
    });

    expect(result.sendState.status).toBe("failed");
    expect(result.sendState.message).toBe("串口写入失败");
    expect(result.draftPid.i).toBe(0.35);
    expect(result.appliedPid.i).toBe(0);
  });

  it("surfaces protocol timeout errors as failed delivery attempts", async () => {
    const state = updateDraftPid(createPidSessionState(), "d", 0.42);

    const result = await sendDraftPid(state, {
      writable: true,
      write: vi.fn().mockRejectedValue(
        new PidDeliveryError("timeout", "等待设备 ACK 超时")
      )
    });

    expect(result.sendState.status).toBe("failed");
    expect(result.sendState.message).toBe("等待设备 ACK 超时");
    expect(result.draftPid.d).toBe(0.42);
    expect(result.appliedPid.d).toBe(0);
  });
});
