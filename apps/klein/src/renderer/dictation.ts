import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DICTATION_RATE, DICTATION_SECONDS } from "../shared/dictation.js";
import { heldShortcut } from "./shortcuts.js";

/** Starts or stops dictation in the chat in front: its shortcut. */
export const DICTATE_EVENT = "klein:dictate";

type State =
  | { phase: "idle" | "preparing" | "permission" | "transcribing"; stream?: undefined }
  | { phase: "recording"; stream: MediaStream };

const status = {
  idle: "",
  preparing: "Preparing local dictation…",
  permission: "Waiting for microphone access…",
  recording: `Listening… Stop when finished or press Esc to discard. Limit ${DICTATION_SECONDS} seconds.`,
  transcribing: "Transcribing on this computer…",
};

async function record(stream: MediaStream, signal: AbortSignal, ready: (stop: () => void) => void) {
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  const stopped = new Promise<void>((resolve, reject) => {
    recorder.ondataavailable = event => chunks.push(event.data);
    recorder.onerror = () => reject(new Error("Recording failed."));
    recorder.onstop = () => resolve();
  });
  const stop = () => {
    if (recorder.state !== "inactive") recorder.stop();
  };
  signal.addEventListener("abort", stop, { once: true });
  recorder.start();
  ready(stop);
  const limit = setTimeout(stop, DICTATION_SECONDS * 1000);
  try {
    await stopped;
    return new Blob(chunks, { type: recorder.mimeType });
  } finally {
    clearTimeout(limit);
    signal.removeEventListener("abort", stop);
  }
}

async function decodeRecording(blob: Blob): Promise<Float32Array> {
  const context = new OfflineAudioContext(1, 1, DICTATION_RATE);
  const buffer = await context.decodeAudioData(await blob.arrayBuffer());
  return buffer.getChannelData(0).slice(0, DICTATION_RATE * DICTATION_SECONDS);
}

/** The words as they go between `before` and `after`: a space where two words would touch, none inside brackets or before a comma. */
export function spaced(text: string, before: string, after: string): string {
  const lead = before === "" || /[\s([{“‘«¿¡]$|(?:^|\s)["'`]$/.test(before) ? "" : " ";
  const trail = after === "" || /^[\s.,;:!?)\]}”’»"'`…]/.test(after) ? "" : " ";
  return lead + text + trail;
}

/** Holding Esc a moment too long must not go on to stop the agent. */
function ignoreHeldEscape() {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && event.repeat) {
      event.preventDefault();
      event.stopPropagation();
    } else window.removeEventListener("keydown", onKeyDown, true);
  };
  window.addEventListener("keydown", onKeyDown, true);
}

export function useDictation(enabled: boolean, chatId: string, sessionId: string, onText: (text: string) => void) {
  const [{ phase, stream }, setState] = useState<State>({ phase: "idle" });
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const finish = useRef<(() => void) | null>(null);
  // The draft may be edited while it records: the words go into the one there is when they arrive.
  const insert = useRef(onText);
  insert.current = onText;

  function cancel() {
    if (active.current) {
      active.current.abort();
      window.klein.cancelDictation();
    }
    active.current = null;
    finish.current = null;
    setState({ phase: "idle" });
    setError("");
  }

  // Never insert a late result into another chat.
  useLayoutEffect(() => cancel, [enabled, chatId, sessionId]);

  // Only duck during capture. Permissions, model preparation and local
  // transcription can take much longer than the recording itself.
  useLayoutEffect(() => {
    if (phase !== "recording") return;
    window.klein.setDictationRecording(true);
    return () => window.klein.setDictationRecording(false);
  }, [phase]);

  async function start() {
    if (!enabled || active.current) return;
    const task = new AbortController();
    active.current = task;
    const { signal } = task;
    setError("");
    window.addEventListener("pagehide", cancel, { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) cancel();
    }, { signal });
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
      ignoreHeldEscape();
    }, { capture: true, signal });
    let problem = "Couldn't prepare dictation. Check your connection and available disk space.";
    try {
      setState({ phase: "preparing" });
      await window.klein.prepareDictation();
      if (signal.aborted) return;
      setState({ phase: "permission" });
      problem = "Couldn't access the microphone. Check your input device and microphone permissions.";
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      let blob: Blob;
      try {
        if (signal.aborted) return;
        problem = "Couldn't record audio. Check your microphone and try again.";
        blob = await record(stream, signal, stop => {
          finish.current = stop;
          setState({ phase: "recording", stream });
        });
      } finally {
        for (const track of stream.getTracks()) track.stop();
      }
      if (signal.aborted) return;
      finish.current = null;
      setState({ phase: "transcribing" });
      problem = "Couldn't transcribe the recording. Try again.";
      const samples = await decodeRecording(blob);
      if (signal.aborted) return;
      const text = (await window.klein.transcribe(samples)).trim();
      if (signal.aborted) return;
      if (text) insert.current(text);
      else setError("No speech detected. Try again.");
    } catch {
      if (!signal.aborted) setError(problem);
    } finally {
      if (active.current === task) {
        task.abort();
        active.current = null;
        finish.current = null;
        setState({ phase: "idle" });
      }
    }
  }

  // The shortcut only starts and stops. Pressed again while it gets ready or
  // transcribes, it would throw the words away; Esc and the button do that.
  const shortcut = useRef(() => {});
  shortcut.current = () => {
    if (phase === "idle") void start();
    else finish.current?.();
  };
  useEffect(() => {
    if (!enabled) return;
    const onShortcut = () => shortcut.current();
    // Held down, it would stop the recording it just started.
    const onKeyDown = (event: KeyboardEvent) => {
      if (heldShortcut(event, "dictate")) event.preventDefault();
    };
    window.addEventListener(DICTATE_EVENT, onShortcut);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener(DICTATE_EVENT, onShortcut);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [enabled]);

  return {
    phase, stream, active: phase !== "idle", error, cancel, dismissError: () => setError(""), status: status[phase],
    label: phase === "recording" ? "Stop dictation" : phase === "idle" ? "Dictate message" : "Cancel dictation",
    /** Ends the recording and keeps it; nothing before or after one. */
    finish: () => finish.current?.(),
    click: phase === "idle" ? start : finish.current ?? cancel,
  };
}
