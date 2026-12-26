import { useEffect, useRef, useState } from "react";
import type { ProviderId } from "@klein-kit/core";
import { KleinMark } from "./klein-mark.js";
import type { PigmentScene, SceneStep } from "./pigment-scene.js";

/**
 * The pigment behind the first run: the whole window in the opening, a panel
 * beside the steps after it. Without a GPU it is the same blue with Klein's
 * mark on it, so nothing here may be needed to get through setup.
 */
export function Pigment({ step, ready }: { step: SceneStep; ready: readonly ProviderId[] }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<PigmentScene | null>(null);
  const latest = useRef({ step, ready });
  latest.current = { step, ready };
  const [state, setState] = useState<"loading" | "alive" | "still">("loading");

  useEffect(() => {
    if (!("WebGL2RenderingContext" in window)) {
      setState("still");
      return;
    }
    let gone = false;
    const canvas = document.createElement("canvas");
    canvas.addEventListener("webglcontextlost", () => { if (!gone) setState("still"); });
    const load = async () => {
      const { createPigmentScene } = await import("./pigment-scene.js");
      if (gone) return;
      hostRef.current?.append(canvas);
      const scene = createPigmentScene(canvas, window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      sceneRef.current = scene;
      scene?.agents(latest.current.ready);
      scene?.go(latest.current.step);
      setState(scene === null ? "still" : "alive");
    };
    load().catch(() => { if (!gone) setState("still"); });
    return () => {
      gone = true;
      sceneRef.current?.dispose();
      sceneRef.current = null;
      canvas.remove();
    };
  }, []);

  useEffect(() => sceneRef.current?.go(step), [step]);
  const key = ready.join();
  useEffect(() => sceneRef.current?.agents(latest.current.ready), [key]);

  return (
    <div aria-hidden="true" className="onb-pigment" data-full={step === "Opening"} data-state={state} ref={hostRef}>
      {state === "still" && <KleinMark className="onb-pigment-mark" size={96} />}
    </div>
  );
}
