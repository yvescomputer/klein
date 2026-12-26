/**
 * The opening's sound, made on the spot rather than played from a file: a
 * plate that sings while figures form on it, a breath in, and the chord Klein
 * appears on. The scene calls each part as it happens, so the two can't drift.
 */
export interface PigmentSound {
  /** The plate starts to sing; `until` seconds later Klein appears. */
  rise(until: number): void;
  reveal(): void;
  land(): void;
  /** Klein ploughing: how fast, 0…1, and where, −1…1. */
  plough(speed: number, side: number): void;
  settle(): void;
  mute(muted: boolean): void;
  /** Fades out and lets go of the audio device. */
  stop(): void;
}

const LOUDNESS = 0.6;
const note = (semitones: number) => 146.83 * 2 ** (semitones / 12); // from D3

/** Builds the sound on any context, a recording one too. */
export function createScore(context: BaseAudioContext) {
  const now = () => context.currentTime;
  const gain = (value: number, to: AudioNode) => {
    const node = context.createGain();
    node.gain.value = value;
    node.connect(to);
    return node;
  };
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -14;
  limiter.ratio.value = 6;
  limiter.attack.value = 0.004;
  limiter.release.value = 0.3;
  const master = gain(LOUDNESS, context.destination);
  limiter.connect(master);

  const noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
  const grain = noise.getChannelData(0);
  for (let i = 0; i < grain.length; i++) grain[i] = Math.random() * 2 - 1;
  const hall = context.createBuffer(2, Math.round(context.sampleRate * 4.5), context.sampleRate);
  for (let side = 0; side < 2; side++) {
    const data = hall.getChannelData(side);
    let soft = 0;
    for (let i = 0; i < data.length; i++) {
      const t = i / data.length;
      // The tail gets duller as it dies, as it does in a room.
      soft += (Math.random() * 2 - 1 - soft) * (0.75 - 0.65 * t);
      data[i] = soft * (1 - t) ** 3.2;
    }
  }
  const room = context.createConvolver();
  room.buffer = hall;
  room.connect(gain(0.9, limiter));
  const dry = gain(0.75, limiter);
  const wet = gain(0.6, room);
  const out = gain(1, dry);
  out.connect(wet);

  const tone = (type: OscillatorType, frequency: number, from: number, until: number, to: AudioNode, detune = 0) => {
    const oscillator = context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    oscillator.detune.value = detune;
    oscillator.connect(to);
    oscillator.start(from);
    oscillator.stop(until);
    return oscillator;
  };
  const hiss = (from: number, until: number, to: AudioNode) => {
    const source = context.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    source.connect(to);
    source.start(from, Math.random());
    source.stop(until);
  };
  const filter = (type: BiquadFilterType, frequency: number, q: number, to: AudioNode) => {
    const node = context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    node.connect(to);
    return node;
  };
  const pan = (side: number, to: AudioNode) => {
    const node = context.createStereoPanner();
    node.pan.value = side;
    node.connect(to);
    return node;
  };
  /** Up over `attack`, then away over `release`. */
  const swell = (peak: number, at: number, attack: number, hold: number, release: number, to: AudioNode) => {
    const node = gain(0, to);
    node.gain.setValueAtTime(0, at);
    node.gain.linearRampToValueAtTime(peak, at + attack);
    node.gain.setValueAtTime(peak, at + attack + hold);
    node.gain.exponentialRampToValueAtTime(0.0001, at + attack + hold + release);
    node.gain.linearRampToValueAtTime(0, at + attack + hold + release + 0.02);
    return node;
  };
  const bell = (frequency: number, at: number, level: number, side: number) => {
    const place = pan(side, out);
    for (const [ratio, share, length] of [[1, 1, 2.6], [2.76, 0.32, 1.3], [5.4, 0.12, 0.6]] as const) {
      tone("sine", frequency * ratio, at, at + length + 0.1, swell(level * share, at, 0.006, 0, length, place));
    }
  };
  const thud = (at: number, level: number, high: number, length: number) => {
    const body = tone("sine", high, at, at + length + 0.1, swell(level, at, 0.004, 0.03, length, out));
    body.frequency.setValueAtTime(high, at);
    body.frequency.exponentialRampToValueAtTime(36, at + length * 0.45);
    hiss(at, at + 0.5, filter("lowpass", 900, 0.4, swell(level * 0.5, at, 0.002, 0.01, 0.3, out)));
  };

  const track = pan(0, out);
  const drag = gain(0, track);
  const scrape = filter("bandpass", 1500, 0.7, drag);
  let dragging = false;

  return {
    master,
    rise(until: number) {
      const start = now() + 0.02;
      const end = start + until;
      // The breath in stops just short: a moment of nothing, then the chord.
      const cut = end - 0.16;
      const plate = gain(1, out);
      plate.gain.setValueAtTime(1, cut - 0.03);
      plate.gain.linearRampToValueAtTime(0, cut);

      const low = filter("lowpass", 90, 1.2, gain(0.1, plate));
      low.frequency.setValueAtTime(90, start);
      low.frequency.exponentialRampToValueAtTime(1500, cut);
      const swelling = gain(0, low);
      swelling.gain.setValueAtTime(0, start);
      swelling.gain.linearRampToValueAtTime(1, start + 2.2);
      for (const [semitones, detune] of [[-12, -7], [-12, 6], [-5, 4], [-24, 0]] as const) tone("sawtooth", note(semitones), start, end, swelling, detune);
      tone("sine", note(-24), start, end, swell(0.15, start, 1.6, Math.max(0, until - 2.2), 0.5, plate));

      // One chord for each figure in the powder: glassy, slow, a little out of tune with itself.
      const figures = [[0, 7, 14, 17], [-4, 3, 10, 19], [-2, 5, 12, 21], [-5, 7, 14, 23]];
      figures.forEach((chord, i) => {
        const at = start + 0.5 + (i * (until - 0.6)) / figures.length;
        chord.forEach((semitones, voice) => {
          const place = pan((voice - 1.5) * 0.45, plate);
          for (const drift of [-5, 5]) tone("sine", note(semitones + 12), at, at + 4, swell(0.095, at + voice * 0.09, 0.7, 0.4, 1.9, place), drift);
          tone("triangle", note(semitones + 24), at, at + 4, swell(0.026, at + voice * 0.13, 0.9, 0.2, 1.6, place));
        });
      });

      // Grains taking off.
      const air = filter("bandpass", 260, 1.1, plate);
      air.frequency.setValueAtTime(260, start);
      air.frequency.exponentialRampToValueAtTime(6800, cut);
      const breath = gain(0, air);
      breath.gain.setValueAtTime(0.0001, start);
      breath.gain.exponentialRampToValueAtTime(0.02, start + until * 0.4);
      breath.gain.exponentialRampToValueAtTime(0.6, cut);
      hiss(start, end, breath);
      const climbing = gain(0, plate);
      climbing.gain.setValueAtTime(0.0001, start + until * 0.5);
      climbing.gain.exponentialRampToValueAtTime(0.07, cut);
      for (const semitones of [0, 7, 12]) {
        tone("sawtooth", note(semitones), start + until * 0.5, end, climbing, semitones).frequency.exponentialRampToValueAtTime(note(semitones + 24), cut);
      }
    },
    reveal() {
      const at = now() + 0.005;
      thud(at, 1.1, 170, 2.6);
      hiss(at, at + 3, filter("highpass", 3200, 0.3, swell(0.16, at, 0.004, 0.02, 2.4, out)));
      const open = filter("lowpass", 500, 0.8, out);
      open.frequency.setValueAtTime(500, at);
      open.frequency.exponentialRampToValueAtTime(6400, at + 0.35);
      open.frequency.exponentialRampToValueAtTime(420, at + 6);
      [-24, -12, -5, 0, 4, 7, 12, 14, 16, 19].forEach((semitones, voice) => {
        const level = swell(semitones < 0 ? 0.13 : 0.09, at, 0.03, 1.1, 5, pan(voice % 2 === 0 ? -0.55 : 0.55, open));
        for (const detune of [-9, 0, 8]) tone("sawtooth", note(semitones), at, at + 6.4, level, detune);
      });
      // Light falling: high notes scattered further and further apart.
      for (let i = 0; i < 18; i++) {
        const pick = [24, 28, 31, 36, 38, 40, 43][Math.floor(Math.random() * 7)]!;
        bell(note(pick), at + 0.12 + (i / 18) ** 1.6 * 4.2, 0.06 * (1 - i / 24), Math.random() * 1.6 - 0.8);
      }
    },
    land() {
      const at = now() + 0.005;
      thud(at, 0.7, 120, 0.9);
      hiss(at, at + 1, filter("bandpass", 2400, 0.6, swell(0.2, at, 0.004, 0.02, 0.6, out)));
    },
    plough(speed: number, side: number) {
      const at = now();
      if (speed > 0 && !dragging) {
        dragging = true;
        hiss(at, at + 30, scrape);
      }
      drag.gain.setTargetAtTime(speed * 0.3, at, 0.06);
      scrape.frequency.setTargetAtTime(700 + speed * 1500, at, 0.08);
      track.pan.setTargetAtTime(side * 0.6, at, 0.1);
    },
    settle() {
      const at = now() + 0.02;
      [[24, 0], [31, 0.14], [36, 0.3], [40, 0.52]].forEach(([semitones, wait], i) => bell(note(semitones!), at + wait!, 0.17, i * 0.4 - 0.6));
      [-12, 0, 7, 16, 21].forEach((semitones, voice) => {
        for (const detune of [-6, 6]) tone("triangle", note(semitones), at, at + 7, swell(0.1, at, 1.1, 0.8, 4.6, pan(voice * 0.3 - 0.6, out)), detune);
      });
    },
  };
}

export function createPigmentSound(muted: boolean): PigmentSound | null {
  let context: AudioContext;
  try {
    context = new AudioContext({ latencyHint: "interactive" });
  } catch {
    return null;
  }
  const { master, ...score } = createScore(context);
  master.gain.value = muted ? 0 : LOUDNESS;
  return {
    ...score,
    mute(quiet) {
      master.gain.setTargetAtTime(quiet ? 0 : LOUDNESS, context.currentTime, 0.05);
    },
    stop() {
      master.gain.setTargetAtTime(0, context.currentTime, 0.35);
      window.setTimeout(() => void context.close().catch(() => undefined), 2200);
    },
  };
}
