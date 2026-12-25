/**
 * The packaged renderer's math-engine.ts (build.mjs substitutes it): KaTeX
 * comes in its own chunk, loaded the first time a reply has a formula (or
 * soon after startup, when idle). Until then a formula shows as its source,
 * and every reply waiting on it renders again once it's here.
 */
type RenderTex = (tex: string, display: boolean) => string;

let render: RenderTex | undefined;
let loading: Promise<void> | undefined;
const waiting = new Set<() => void>();

export function loadMath(): Promise<void> {
  if (loading === undefined) {
    loading = import("./math-engine-impl.js").then((module) => {
      render = module.renderTex;
      const listeners = [...waiting];
      waiting.clear();
      for (const listener of listeners) listener();
    });
    loading.catch(() => {
      loading = undefined;
    });
  }
  return loading;
}

export function renderTexNow(tex: string, display: boolean): string | undefined {
  if (render !== undefined) return render(tex, display);
  void loadMath();
  return undefined;
}

export function isMathReady(): boolean {
  return render !== undefined;
}

export function onMathReady(listener: () => void): () => void {
  if (render !== undefined) {
    // Loaded between the render that needed it and this subscription.
    queueMicrotask(listener);
    return () => undefined;
  }
  waiting.add(listener);
  void loadMath();
  return () => {
    waiting.delete(listener);
  };
}
