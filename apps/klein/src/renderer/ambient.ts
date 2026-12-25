/**
 * One slow clock for everything that moves for as long as an agent works:
 * spinners, shimmering labels, pulsing dots and the orbs.
 *
 * Left to themselves, endless CSS animations and canvas loops draw on every
 * frame of the screen, and one 14px spinner then keeps the renderer, the
 * compositor and the GPU process busy 240 times a second. Here they all move
 * in the same frame, FPS times a second, and nothing wakes in between.
 */
export const AMBIENT_FPS = 30;
const STEP = 1000 / AMBIENT_FPS;

type Tick = (now: number) => void;
const ticks = new Set<Tick>();
let timer: ReturnType<typeof setTimeout> | undefined;
let frame: number | undefined;

/** How long from `now` to the next step. A timer may fire a little before its step; that step is not run twice. */
export function untilNextStep(now: number): number {
  const left = STEP - (now % STEP);
  return left < STEP / 4 ? left + STEP : left;
}

function wait(): void {
  timer = setTimeout(() => {
    timer = undefined;
    // What the ticks change and the callback below share one frame. A hidden or
    // covered window gets no frames, so there the clock stops until it is seen again.
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (ticks.size > 0) wait();
    });
    const now = performance.now();
    for (const tick of [...ticks]) tick(now);
  }, untilNextStep(performance.now()));
}

/** Call `tick` on every step of the clock until the returned function is called. */
export function onAmbientTick(tick: Tick): () => void {
  ticks.add(tick);
  if (timer === undefined && frame === undefined) wait();
  return () => {
    ticks.delete(tick);
    if (ticks.size > 0) return;
    if (timer !== undefined) clearTimeout(timer);
    if (frame !== undefined) cancelAnimationFrame(frame);
    timer = frame = undefined;
  };
}

/**
 * Put the page's endless CSS animations on the clock as they start. Finite
 * ones (menus opening, rows arriving) and scroll-driven ones keep the screen's
 * own rate. Returns a function that hands them back.
 */
export function adoptAmbientAnimations(doc: Document = document): () => void {
  const running = new Map<Animation, Element>();
  const offScreen = new Set<Element>();
  let stop: (() => void) | undefined;

  /** Its class or its element is gone. Heard as an event: asking an animation for its state settles the page's styles. */
  const release = (animation: Animation) => {
    const target = running.get(animation);
    if (target === undefined) return;
    running.delete(animation);
    if (![...running.values()].includes(target)) {
      seen.unobserve(target);
      offScreen.delete(target);
    }
    update();
  };
  const tick = (now: number) => {
    for (const [animation, target] of running) if (!offScreen.has(target)) animation.currentTime = now;
  };
  /** The clock runs only while something on it can be seen. */
  const update = () => {
    if ([...running.values()].some((target) => !offScreen.has(target))) stop ??= onAmbientTick(tick);
    else {
      stop?.();
      stop = undefined;
    }
  };
  // A spinner scrolled away, taken out, or in a chat kept behind the open one, holds still.
  const seen = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) offScreen.delete(target);
      else offScreen.add(target);
    }
    update();
  });
  const adopt = (event: AnimationEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    for (const animation of target.getAnimations({ subtree: event.pseudoElement !== "" })) {
      if (!(animation instanceof CSSAnimation) || running.has(animation)) continue;
      const effect = animation.effect;
      if (!(effect instanceof KeyframeEffect) || effect.target !== target || (effect.pseudoElement ?? "") !== event.pseudoElement) continue;
      if (animation.timeline !== doc.timeline || effect.getTiming().iterations !== Infinity) continue;
      animation.pause();
      animation.addEventListener("cancel", () => release(animation), { once: true });
      running.set(animation, target);
      seen.observe(target);
    }
    update();
  };

  doc.addEventListener("animationstart", adopt, true);
  return () => {
    doc.removeEventListener("animationstart", adopt, true);
    stop?.();
    seen.disconnect();
    for (const animation of running.keys()) animation.play();
    running.clear();
  };
}
