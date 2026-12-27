import { useEffect, useRef } from "react";
import type { useDictation } from "./dictation.js";
import { Microphone } from "./icons/index.js";

const line = "M1 8H17";

// Taper the wave to a fixed point at either end of the button.
function wave(level: number, time: number) {
  if (level < 0.005) return line;
  let d = "M1 8";
  for (let x = 1; x < 16; x += 0.5) {
    const angle = Math.PI * x / 16;
    const y = Math.sin(angle) ** 2 * Math.sin(4 * angle - time * 0.014);
    d += `L${x + 1} ${(8 + 6 * level * y).toFixed(2)}`;
  }
  return d + "L17 8";
}

function animate(stream: MediaStream, path: SVGPathElement) {
  let context: AudioContext | undefined;
  let analyser: AnalyserNode;
  try {
    context = new AudioContext();
    analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    // Tap the recorder's stream without routing the microphone to the speakers.
    context.createMediaStreamSource(stream).connect(analyser);
  } catch {
    // Dictation still works if Web Audio cannot open the input.
    void context?.close();
    return;
  }

  const samples = new Float32Array(analyser.fftSize);
  let level = 0;
  let velocity = 0;
  let last = performance.now();
  function draw(now: number) {
    analyser.getFloatTimeDomainData(samples);
    let power = 0;
    for (const sample of samples) power += sample * sample;
    const rms = Math.sqrt(power / samples.length);
    const target = Math.min(1, Math.sqrt(Math.max(0, rms - 0.005) * 10));

    // A damped spring follows syllables and settles back to silence.
    const dt = Math.max(0, Math.min(0.032, (now - last) / 1000));
    last = now;
    velocity += ((target - level) * 650 - velocity * 34) * dt;
    level += velocity * dt;
    path.setAttribute("d", wave(level, now));
    frame = requestAnimationFrame(draw);
  }
  let frame = requestAnimationFrame(draw);
  return () => {
    cancelAnimationFrame(frame);
    void context.close();
    path.setAttribute("d", line);
  };
}

type Props = Pick<ReturnType<typeof useDictation>, "phase" | "stream">;

export function DictationGlyph({ phase, stream }: Props) {
  const path = useRef<SVGPathElement>(null);
  useEffect(() => {
    if (!stream || !path.current || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    return animate(stream, path.current);
  }, [stream]);

  return (
    <span className="dictation-glyph" data-phase={phase} aria-hidden="true">
      <Microphone size={16} />
      <svg className="dictation-wave" viewBox="0 0 18 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path ref={path} d={line} />
        {phase !== "idle" && phase !== "recording" && <path className="dictation-glint" d={line} />}
      </svg>
    </span>
  );
}
