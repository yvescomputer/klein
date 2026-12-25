// A ScreenHost with no screen behind it, for the tests and, through
// KLEIN_SCREEN_HOST=<this file>, for an app run from source. It plays
// KLEIN_SCREEN_VIDEO (H.264, Annex B, one access unit delimiter per frame),
// takes "klein" as its password, and remembers what it was sent.
import { readFileSync } from "node:fs";

const DISPLAYS = [
  { id: "one", name: "Studio Display", width: 1280, height: 800, scale: 2, primary: true },
  { id: "two", name: "Built-in Display", width: 1280, height: 800, scale: 2, primary: false },
];

/** One entry per access unit. */
export function accessUnits(bytes) {
  const starts = [];
  for (let i = 0; i + 4 < bytes.length; i++) {
    if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1 && (bytes[i + 3] & 31) === 9) starts.push(bytes[i - 1] === 0 ? i - 1 : i);
  }
  return starts.map((start, i) => bytes.subarray(start, starts[i + 1] ?? bytes.length));
}

const hasKeyframe = (unit) => {
  for (let i = 0; i + 4 < unit.length; i++) if (unit[i] === 0 && unit[i + 1] === 0 && unit[i + 2] === 1 && (unit[i + 3] & 31) === 5) return true;
  return false;
};

function videoFrame(seq, keyframe, data) {
  const out = new Uint8Array(16 + data.length);
  const view = new DataView(out.buffer);
  out[0] = 1;
  out[1] = keyframe ? 1 : 0;
  view.setUint32(4, seq);
  view.setUint32(8, Date.now() >>> 0);
  view.setUint16(12, 1280);
  view.setUint16(14, 800);
  out.set(data, 16);
  return out;
}

export function createScreenHost({ video = process.env.KLEIN_SCREEN_VIDEO, platform = process.env.KLEIN_SCREEN_PLATFORM ?? "macos", status = {} } = {}) {
  const units = video ? accessUnits(readFileSync(video)) : [];
  const host = {
    sessions: [],
    opened: [],
    current: { platform, available: true, locked: process.env.KLEIN_SCREEN_LOCKED === "1", displays: DISPLAYS, ...status },
    status: async () => host.current,
    requestPermissions: async () => {},
    dispose: async () => {},
    async open(options) {
      host.opened.push(options);
      let sink, timer, next = 0, seq = 0, credit = 3, paused = false, over = false;
      const session = {
        got: [],
        closed: undefined,
        start(out) {
          sink = session.sink = out;
          sink.message({ t: "hello", session: options.session, platform, displays: DISPLAYS, display: options.display ?? "one", locked: !!host.current.locked, viewOnly: options.viewOnly, cursor: true });
          timer = units.length ? setInterval(() => {
            if (paused || credit <= 0) return;
            credit--;
            const unit = units[next];
            sink.video(videoFrame(++seq, hasKeyframe(unit), unit));
            next = (next + 1) % units.length;
          }, 33) : undefined;
        },
        message(message) {
          session.got.push(message);
          switch (message.t) {
            case "ack": credit++; return;
            case "pause": paused = true; return;
            case "resume": case "refresh": paused = false; next = 0; return;
            case "display": return sink.message({ t: "displays", displays: DISPLAYS, display: message.id });
            case "text": return sink.message({ t: "typed", id: message.id, ok: true });
            case "lock": host.current = { ...host.current, locked: true }; return sink.message({ t: "state", locked: true });
            case "unlock": {
              const ok = message.password === "klein";
              if (ok) {
                host.current = { ...host.current, locked: false };
                sink.message({ t: "state", locked: false });
              }
              return sink.message({ t: "unlocked", id: message.id, ok, ...(ok ? {} : { message: "That password didn’t work." }) });
            }
          }
        },
        close(reason = "closed") {
          if (over) return;
          over = true;
          session.closed = reason;
          clearInterval(timer);
        },
      };
      host.sessions.push(session);
      return session;
    },
  };
  return host;
}
