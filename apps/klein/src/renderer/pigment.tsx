import { useEffect, useRef, useState } from "react";
import type { ProviderId } from "@klein-kit/core";
import { KleinMark } from "./klein-mark.js";
import type { PigmentScene, SceneStep } from "./pigment-scene.js";
import type { PigmentSound } from "./pigment-sound.js";

/**
 * The pigment behind the first run: the whole window in the opening, a panel
 * beside the steps after it. Without a GPU it is the same blue with Klein's
 * mark on it, so nothing here may be needed to get through setup.
 */
export function Pigment({ step, ready, muted }: { step: SceneStep; ready: readonly ProviderId[]; muted: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<PigmentScene | null>(null);
  const soundRef = useRef<PigmentSound | null>(null);
  const latest = useRef({ step, ready, muted });
  latest.current = { step, ready, muted };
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
      const [{ createPigmentScene }, { createPigmentSound }] = await Promise.all([import("./pigment-scene.js"), import("./pigment-sound.js")]);
      if (gone) return;
      hostRef.current?.append(canvas);
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      // The sound belongs to the movement: without one there is no other.
      const sound = calm || latest.current.step !== "Opening" ? null : createPigmentSound(latest.current.muted);
      const scene = createPigmentScene(canvas, calm, sound);
      if (scene === null) sound?.stop();
      else soundRef.current = sound;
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
      soundRef.current?.stop();
      soundRef.current = null;
      canvas.remove();
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.go(step);
    if (step === "Opening") return;
    soundRef.current?.stop();
    soundRef.current = null;
  }, [step]);
  useEffect(() => soundRef.current?.mute(muted), [muted]);
  const key = ready.join();
  useEffect(() => sceneRef.current?.agents(latest.current.ready), [key]);

  return (
    <div aria-hidden="true" className="onb-pigment" data-full={step === "Opening"} data-state={state} ref={hostRef}>
      {state === "still" && <KleinMark className="onb-pigment-mark" size={96} />}
    </div>
  );
}
