const FRAME_START = 0x02;
const FRAME_END = 0x03;

export const checksumForPayload = (payload: string): string => {
  let total = 0;
  for (const char of payload) {
    total = (total + char.charCodeAt(0)) & 0xff;
  }
  return total.toString(16).toUpperCase().padStart(2, "0");
};

export const buildProtocolFrame = (payload: string): Buffer => {
  const checksum = checksumForPayload(payload);
  return Buffer.from(
    [FRAME_START, ...Buffer.from(`${payload}|${checksum}`, "utf8"), FRAME_END]
  );
};

export const frameMarkers = {
  start: FRAME_START,
  end: FRAME_END
};
