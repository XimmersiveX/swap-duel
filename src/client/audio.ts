/** Sound effects made on the fly with Web Audio: no files to download, works offline. */
export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastPop = 0;
  private lastHiss = 0;
  private lastCrack = 0;
  /** Runs of sun and bloom sounds: when the last one played, and how far up the scale it was (see runStep). */
  private sunRun = { last: 0, step: 0 };
  private bloomRun = { last: 0, step: 0 };
  enabled = true;

  /** Browsers only allow audio after a user gesture: call from the first tap. */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      const comp = this.ctx.createDynamicsCompressor();
      this.master.connect(comp).connect(this.ctx.destination);
      const len = this.ctx.sampleRate;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    // Not just 'suspended': iOS says 'interrupted' after a call or Siri, and only a resume brings it back.
    if (this.ctx.state !== 'running') void this.ctx.resume();
  }

  /** The audio context once the first tap has made it (the music plays through it too), whatever `enabled` says. */
  get context(): AudioContext | null {
    return this.ctx;
  }

  /** The second of white noise the effects are cut from (the music's soft ticks are too). */
  get noiseBuffer(): AudioBuffer | null {
    return this.noiseBuf;
  }

  private ready(): AudioContext | null {
    return this.enabled && this.ctx && this.ctx.state === 'running' ? this.ctx : null;
  }

  private tone(
    freq: number,
    dur: number,
    opts: { type?: OscillatorType; gain?: number; delay?: number; to?: number; attack?: number } = {},
  ) {
    const ctx = this.ready();
    if (!ctx || !this.master) return;
    const t0 = ctx.currentTime + (opts.delay ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = opts.type ?? 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (opts.to) osc.frequency.exponentialRampToValueAtTime(opts.to, t0 + dur);
    const peak = opts.gain ?? 0.3;
    // Silent until its start too: a delayed start can fall a sample before the first gain event.
    g.gain.value = 0.0001;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + (opts.attack ?? 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  private noise(
    dur: number,
    opts: { filter?: BiquadFilterType; freq?: number; to?: number; q?: number; gain?: number; delay?: number; attack?: number } = {},
  ) {
    const ctx = this.ready();
    if (!ctx || !this.master || !this.noiseBuf) return;
    const t0 = ctx.currentTime + (opts.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = opts.filter ?? 'lowpass';
    f.frequency.setValueAtTime(opts.freq ?? 1000, t0);
    if (opts.to) f.frequency.exponentialRampToValueAtTime(opts.to, t0 + dur);
    f.Q.value = opts.q ?? 1;
    const g = ctx.createGain();
    // With an attack the noise swells steadily to its peak first; without, it starts there.
    // (The gain holds its starting value before t0 as well: a delayed start can fall a sample before it.)
    const start = opts.attack ? 0.0001 : (opts.gain ?? 0.3);
    g.gain.value = start;
    g.gain.setValueAtTime(start, t0);
    if (opts.attack) g.gain.linearRampToValueAtTime(opts.gain ?? 0.3, t0 + opts.attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t0, Math.random() * 0.5);
    src.stop(t0 + dur + 0.02);
  }

  swap() {
    this.noise(0.09, { filter: 'bandpass', freq: 900, to: 2200, q: 2, gain: 0.25 });
  }

  invalid() {
    this.tone(220, 0.08, { type: 'square', gain: 0.08 });
    this.tone(180, 0.1, { type: 'square', gain: 0.08, delay: 0.09 });
  }

  /**
   * A swipe the board didn't take (the gems under it had moved on): one soft, dull tap that dips, a
   * finger on felt. Shorter and quieter than `invalid`, whose two notes say "no match"; this only
   * says "again".
   */
  refused() {
    this.tone(300, 0.07, { type: 'triangle', gain: 0.1, to: 215 });
    this.noise(0.03, { filter: 'bandpass', freq: 650, q: 2.5, gain: 0.1 });
  }

  /** A gem pops; higher with each cascade step. Rate-limited so big blasts don't clip. */
  pop(cascade = 1) {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastPop < 0.025) return;
    this.lastPop = now;
    const base = 520 * 1.0595 ** (Math.min(cascade, 10) * 2) * (1 + (Math.random() - 0.5) * 0.04);
    this.tone(base, 0.14, { type: 'triangle', gain: 0.22, to: base * 1.5 });
    this.tone(base * 2, 0.08, { type: 'sine', gain: 0.08 });
  }

  create() {
    [0, 4, 7, 12].forEach((n, i) => this.tone(660 * 2 ** (n / 12), 0.16, { type: 'triangle', gain: 0.14, delay: i * 0.045 }));
  }

  rocket() {
    this.noise(0.45, { filter: 'bandpass', freq: 600, to: 4000, q: 1.5, gain: 0.35 });
    this.tone(300, 0.35, { type: 'sawtooth', gain: 0.05, to: 900 });
  }

  bomb() {
    this.tone(140, 0.5, { type: 'sine', gain: 0.6, to: 35 });
    this.noise(0.6, { filter: 'lowpass', freq: 1800, to: 120, gain: 0.55 });
  }

  propeller() {
    for (let i = 0; i < 6; i++) this.noise(0.06, { filter: 'bandpass', freq: 1400 + i * 120, q: 4, gain: 0.18, delay: i * 0.05 });
  }

  orb() {
    [0, 4, 7, 11, 14].forEach((n, i) => this.tone(523 * 2 ** (n / 12), 0.6, { type: 'sine', gain: 0.12, delay: i * 0.03, attack: 0.05 }));
    this.noise(0.5, { filter: 'highpass', freq: 5000, gain: 0.08 });
  }

  crate(broken: boolean) {
    this.noise(0.08, { filter: 'bandpass', freq: 380, q: 3, gain: 0.5 });
    this.tone(170, 0.09, { type: 'triangle', gain: 0.25 });
    if (broken) this.noise(0.25, { filter: 'bandpass', freq: 700, to: 250, q: 1, gain: 0.35, delay: 0.04 });
  }

  ice() {
    const f = 2200 + Math.random() * 1400;
    this.tone(f, 0.12, { type: 'sine', gain: 0.1 });
    this.tone(f * 1.5, 0.08, { type: 'sine', gain: 0.06, delay: 0.02 });
    this.noise(0.08, { filter: 'highpass', freq: 4000, gain: 0.1 });
  }

  /**
   * A sun tile lights: a small warm bell, struck soft, with its octave ringing over it and a breath
   * of air. Tiles lit one after another (a rocket down a row of them) each ring a step higher up a
   * major pentatonic from E, so a run of them climbs like a scale and never lands on a sour note; the
   * run starts again after half a second of quiet. Two in the same instant ring once.
   */
  sun() {
    const ctx = this.ready();
    if (!ctx) return;
    const f = this.runStep(this.sunRun, ctx.currentTime, 659.3);
    if (!f) return;
    this.tone(f, 0.5, { type: 'sine', gain: 0.15, attack: 0.008 });
    this.tone(f * 2, 0.3, { type: 'sine', gain: 0.05, delay: 0.02 });
    this.tone(f * 1.5, 0.36, { type: 'triangle', gain: 0.035, delay: 0.07, attack: 0.02 });
    this.noise(0.16, { filter: 'highpass', freq: 6000, gain: 0.035, attack: 0.03 });
  }

  /**
   * The next note of a run of the same sound: a step up a major pentatonic from `base` while they come
   * within half a second of each other, from the bottom again after a pause; null for a second one in
   * the same instant (it sounds once).
   */
  private runStep(run: { last: number; step: number }, now: number, base: number): number | null {
    if (now - run.last < 0.03) return null;
    run.step = now - run.last < 0.5 ? Math.min(run.step + 1, 9) : 0;
    run.last = now;
    return base * 2 ** ([0, 2, 4, 7, 9, 12, 14, 16, 19, 21][run.step] / 12);
  }

  /**
   * A meadow tile comes into bloom: a soft wooden pluck (a kalimba's tine, round and short) with a
   * breath of air opening over it, where the sun tile rings like a bell. Each one in a run is a step
   * up a major pentatonic from G, starting again after half a second of quiet, so a match that opens
   * four tiles plays a little rising figure. Two in the same instant sound once.
   */
  bloom() {
    const ctx = this.ready();
    if (!ctx) return;
    const f = this.runStep(this.bloomRun, ctx.currentTime, 392);
    if (!f) return;
    this.tone(f, 0.28, { type: 'triangle', gain: 0.16, attack: 0.004 });
    this.tone(f * 2, 0.14, { type: 'sine', gain: 0.07, attack: 0.003 });
    this.tone(f * 3, 0.07, { type: 'sine', gain: 0.03 });
    this.noise(0.22, { filter: 'bandpass', freq: 1800, to: 5200, q: 1.2, gain: 0.03, attack: 0.06 });
  }

  /**
   * An ember is put out: water on a hot coal. The steam starts bright and all at once, then dulls and
   * thins as the coal cools (about 0.4 s, most of it gone in the first 0.15), with a fine airy tail
   * over it; a moment in, the coal gives way with a small soft crack. Several embers going out
   * together share one head of steam and each adds only its crack, so a blast doesn't pile up.
   */
  hiss() {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastCrack < 0.02) return;
    this.lastCrack = now;
    const fresh = now - this.lastHiss >= 0.09;
    const vary = 1 + (Math.random() - 0.5) * 0.24;
    if (fresh) {
      this.lastHiss = now;
      this.noise(0.42, { filter: 'bandpass', freq: 6200 * vary, to: 2600 * vary, q: 0.8, gain: 0.11, attack: 0.012 });
      this.noise(0.5, { filter: 'highpass', freq: 7000, gain: 0.045, attack: 0.03 });
    }
    const crack = fresh ? 1 : 0.6;
    this.noise(0.035, { filter: 'bandpass', freq: 1500 * vary, q: 4, gain: 0.16 * crack, delay: 0.05 });
    this.tone(230 * vary, 0.07, { type: 'triangle', gain: 0.09 * crack, to: 110 * vary, delay: 0.05 });
  }

  /**
   * An ember spreads: one call per beat of the animation (0 the flare and the spark's leap, 1 the gem
   * catching, 2 the new ember bursting out). Where the hiss is bright and falls, this is low and
   * climbs: a breath of fire swelling as the spark crosses, a few dry crackles over a whump as the gem
   * takes, then a soft thud with a falling gust and two low notes a tritone apart, the one sour
   * interval among the effects, so it reads as the board getting worse. No louder than the hiss.
   */
  spread(beat: 0 | 1 | 2) {
    if (beat === 0) {
      this.noise(0.15, { filter: 'bandpass', freq: 450, to: 1700, q: 1.4, gain: 0.25, attack: 0.07 });
      this.tone(140, 0.14, { type: 'triangle', gain: 0.06, to: 210, attack: 0.05 });
    } else if (beat === 1) {
      this.noise(0.15, { filter: 'lowpass', freq: 500, to: 1400, gain: 0.34, attack: 0.045 });
      for (const [delay, freq] of [[0, 2600], [0.04, 3300], [0.085, 2200]])
        this.noise(0.022, { filter: 'bandpass', freq: freq * (0.9 + Math.random() * 0.2), q: 5, gain: 0.3, delay: delay + Math.random() * 0.012 });
    } else {
      this.tone(170, 0.2, { type: 'sine', gain: 0.09, to: 80 });
      this.noise(0.26, { filter: 'lowpass', freq: 1500, to: 280, gain: 0.11 });
      this.tone(185, 0.26, { type: 'triangle', gain: 0.05, to: 175, attack: 0.012 });
      this.tone(131, 0.3, { type: 'triangle', gain: 0.05, to: 123, attack: 0.012 });
    }
  }

  /**
   * No moves, so the board reshuffles: an "uh-oh", then from `gather` seconds a whoosh that swells
   * while the gems whirl, under ticks and notes that climb and quicken, and at `burst` a thump and
   * a run of bright notes as they land.
   */
  shuffle(gather: number, burst: number) {
    this.tone(466, 0.13, { type: 'triangle', gain: 0.2 });
    this.tone(349, 0.22, { type: 'triangle', gain: 0.2, delay: 0.13 });
    const whirl = burst - gather;
    this.noise(whirl + 0.06, { filter: 'bandpass', freq: 300, to: 3200, q: 1.2, gain: 0.4, delay: gather, attack: whirl * 0.9 });
    for (let i = 0, t = 0.05; t < whirl - 0.03; t += Math.max(0.04, 0.12 * 0.87 ** i++)) {
      this.noise(0.035, { filter: 'bandpass', freq: 1500 + i * 180, q: 5, gain: 0.2, delay: gather + t });
      this.tone(330 * 2 ** (i / 9), 0.09, { type: 'triangle', gain: 0.05 + i * 0.006, delay: gather + t });
    }
    this.tone(180, 0.22, { type: 'sine', gain: 0.4, to: 60, delay: burst });
    this.noise(0.25, { filter: 'highpass', freq: 3000, gain: 0.16, delay: burst });
    [0, 4, 7, 12, 16, 19, 24].forEach((n, i) => this.tone(659 * 2 ** (n / 12), 0.2, { type: 'triangle', gain: 0.11, delay: burst + 0.03 + i * 0.045 }));
  }

  coin() {
    this.tone(1320, 0.08, { type: 'square', gain: 0.06 });
    this.tone(1760, 0.22, { type: 'square', gain: 0.06, delay: 0.07 });
  }

  cheer(level: number) {
    const notes = level >= 3 ? [0, 4, 7, 12, 16] : level === 2 ? [0, 4, 7, 12] : [0, 4, 7];
    notes.forEach((n, i) => this.tone(523 * 2 ** (n / 12), 0.25, { type: 'triangle', gain: 0.15, delay: i * 0.06 }));
  }

  win() {
    const seq = [0, 4, 7, 12, 7, 12, 16, 19];
    seq.forEach((n, i) => this.tone(523 * 2 ** (n / 12), 0.3, { type: 'triangle', gain: 0.16, delay: i * 0.1 }));
  }

  lose() {
    [7, 3, 0, -5].forEach((n, i) => this.tone(392 * 2 ** (n / 12), 0.35, { type: 'triangle', gain: 0.14, delay: i * 0.16 }));
  }

  star(i: number) {
    this.tone(880 * 2 ** ((i * 4) / 12), 0.3, { type: 'triangle', gain: 0.18 });
    this.tone(1760 * 2 ** ((i * 4) / 12), 0.2, { type: 'sine', gain: 0.06, delay: 0.03 });
  }

  click() {
    this.tone(900, 0.05, { type: 'triangle', gain: 0.12 });
  }

  /** The level is won: two bright chords, the second a step up. */
  levelDone() {
    [0, 4, 7].forEach((n) => this.tone(523 * 2 ** (n / 12), 0.2, { type: 'triangle', gain: 0.13 }));
    [5, 9, 12, 17].forEach((n) => this.tone(523 * 2 ** (n / 12), 0.45, { type: 'triangle', gain: 0.13, delay: 0.14 }));
  }

  /**
   * End-of-level bonus, the i-th leftover move of n. Its notes climb a five-note scale over two
   * octaves, a step a star for up to eleven of them and more slowly for more, so a long run still
   * ends on the same high note.
   */
  private bonusNote(i: number, n: number) {
    const step = Math.round(i * Math.min(1, 10 / Math.max(1, n - 1)));
    return 587 * 2 ** (([0, 2, 4, 7, 9][step % 5] + 12 * Math.floor(step / 5)) / 12);
  }

  /** A star leaves the moves counter: a soft, quick whisk. */
  bonusLaunch(i: number, n: number) {
    this.noise(0.12, { filter: 'bandpass', freq: 1800, to: 5200, q: 2.5, gain: 0.1 });
    this.tone(this.bonusNote(i, n) / 2, 0.07, { type: 'sine', gain: 0.07, to: this.bonusNote(i, n) });
  }

  /** It lands and its gem turns into a power-up: a bell on its note, with a little thump under it. */
  bonusLand(i: number, n: number) {
    const f = this.bonusNote(i, n);
    this.tone(f, 0.32, { type: 'triangle', gain: 0.17 });
    this.tone(f * 2, 0.2, { type: 'sine', gain: 0.07, delay: 0.01 });
    this.tone(190, 0.09, { type: 'sine', gain: 0.22, to: 90 });
  }

  /** The power-ups swell before they go off: a rush that rises for `dur` seconds. */
  bonusCharge(dur: number) {
    this.noise(dur + 0.05, { filter: 'bandpass', freq: 500, to: 5000, q: 1.4, gain: 0.3, attack: dur * 0.9 });
    this.tone(294, dur, { type: 'triangle', gain: 0.1, to: 1175, attack: dur * 0.7 });
  }
}

/** The Vibration setting. */
export const haptics = { enabled: true };

/** Short buzz on phones that support it, when vibration is on. */
export function buzz(ms: number) {
  if (!haptics.enabled) return;
  // Browsers refuse (and log an error) until the player has tapped the page.
  if (navigator.vibrate && (navigator.userActivation?.hasBeenActive ?? true)) navigator.vibrate(ms);
}

/** Note numbers to pitch: 69 is the A above middle C. */
const hz = (note: number) => 440 * 2 ** ((note - 69) / 12);

/** One bar of a tune's harmony: the bass note, and the four notes the harp walks through. */
interface Chord {
  bass: number;
  harp: [number, number, number, number];
}
const chord = (bass: number, ...harp: Chord['harp']): Chord => ({ bass, harp });

const _ = 0; // a rest
/** A part of a tune: some bars of chords and the music box's melody over them, a row of steps (eighth notes) per bar. */
interface Part {
  chords: Chord[];
  melody: number[][];
}

/**
 * How a tune is played: the same few instruments for every tune (which is what makes them one
 * family), set a little differently for each. Lengths are in seconds, loudness is a note's peak.
 */
interface Voice {
  /** The tune's volume next to `LEVEL`. */
  trim: number;
  /** Where the low-pass over the harp and bass closes (Hz): lower is darker. */
  soft: number;
  /** The music box's one echo: how many steps later, and how loud. Never later than `ECHO_MAX`. */
  echo: { steps: number; wet: number };
  /** The bass's notes in a bar: on which step, how far above the chord's bass note, how long, how loud. */
  bass: [step: number, up: number, dur: number, peak: number][];
  /**
   * The harp: which of the chord's four notes it plays on each step of a bar (-1 rests), so its
   * length is also the number of steps in a bar. The first note of a beat is `firm`, the others `light`.
   */
  harp: { wave: OscillatorType; order: number[]; dur: number; firm: number; light: number };
  /** The music box: a sine, with a quick bright ping `ping` semitones up, which is what makes it a chime. */
  box: { dur: number; peak: number; ping: number };
  /** The chance of a star on an off-beat step: while the music box plays, and while it rests. */
  stars: [playing: number, resting: number];
  /** A soft drum, for the tunes that have one: how loud the low thump and the tick are on each step (0: silent). */
  drum?: { thump: number[]; tick: number[] };
}

/** One bar as it is played: its chord, and the music box's steps (null where it rests for a whole section). */
interface Bar {
  chord: Chord;
  melody: number[] | null;
}

/** A whole tune, ready to loop. */
interface Song {
  /** Beats a minute. */
  bpm: number;
  /** Steps in a beat: 2, or 3 for a rocking 6/8. */
  beat: number;
  /** Steps in a bar. */
  steps: number;
  bars: Bar[];
  voice: Voice;
}

/** Seconds a step lasts. */
const stepTime = (s: Song) => 60 / s.bpm / s.beat;

/** Lays a tune's form out bar by bar: its sections in order, each a part with or without the music box. */
function song(bpm: number, beat: number, voice: Voice, form: { part: Part; melody: boolean }[]): Song {
  const bars = form.flatMap(({ part, melody }) => part.chords.map((c, i) => ({ chord: c, melody: melody ? part.melody[i] : null })));
  return { bpm, beat, steps: voice.harp.order.length, bars, voice };
}

/**
 * The home tune's instruments, and the starting point for the others': a triangle harp and bass
 * under a low-pass, the music box with its octave ping and one echo, a star now and then.
 */
const HOME_VOICE: Voice = {
  trim: 1,
  soft: 1500,
  echo: { steps: 3, wet: 0.28 },
  // The root on the first beat, and a lighter touch an octave up on the third.
  bass: [
    [0, 0, 1.6, 0.16],
    [4, 12, 0.8, 0.05],
  ],
  // Up and gently back.
  harp: { wave: 'triangle', order: [0, 1, 2, 1, 3, 2, 1, 2], dur: 0.5, firm: 0.07, light: 0.05 },
  box: { dur: 1.3, peak: 0.13, ping: 12 },
  stars: [0.05, 0.2],
};

/**
 * Home, the room and everything that isn't a level or a match: F major, 84 beats a minute, 32 bars.
 * The tune, then a quiet stretch where the music box rests and only the harp and a few stars play,
 * then the answer again, so the melody isn't heard back to back for ever. Every other tune keeps
 * that shape: a question, an answer, and somewhere a stretch of rest.
 */
const HOME: Song = (() => {
  const F = chord(41, 53, 57, 60, 65);
  const Am = chord(45, 52, 57, 60, 64);
  const Bb = chord(46, 53, 58, 62, 65);
  const C = chord(48, 52, 55, 60, 64);
  const Dm = chord(50, 53, 57, 62, 65);
  const Gm = chord(43, 55, 58, 62, 67);
  /** The opening: a rising question, twice, left hanging on the C chord. */
  const a: Part = {
    chords: [F, Am, Bb, C, Dm, Bb, Gm, C],
    melody: [
      [72, _, 77, _, 81, _, 79, 77],
      [76, _, _, 72, 76, _, _, _],
      [74, _, 77, _, 82, _, 81, 77],
      [79, _, _, 76, 79, _, _, _],
      [81, _, 77, _, 74, _, 77, 81],
      [82, _, 81, _, 77, _, _, _],
      [79, _, 82, _, 81, _, 79, _],
      [76, _, 79, _, 84, _, _, _],
    ],
  };
  /** The answer: falls step by step and comes home to F. */
  const b: Part = {
    chords: [Bb, C, Am, Dm, Bb, C, F, F],
    melody: [
      [82, _, _, 81, 77, _, 74, _],
      [76, _, 79, _, 84, _, 79, _],
      [81, _, _, 79, 76, _, 72, _],
      [74, _, 77, _, 81, _, _, _],
      [82, _, 81, _, 77, _, 74, _],
      [76, _, 72, _, 76, _, 79, _],
      [77, _, _, _, 72, _, 69, _],
      [77, _, _, _, _, _, _, _],
    ],
  };
  return song(84, 2, HOME_VOICE, [
    { part: a, melody: true },
    { part: b, melody: true },
    { part: a, melody: false },
    { part: b, melody: true },
  ]);
})();

/**
 * Dusk Orchard: G major, slower (76), 32 bars. Where the home tune opens by climbing, this one opens
 * by sinking like the sun, a long note and three falling ones (B A G D), over a bass that steps down
 * under it (G, F sharp, E). The harp leaves gaps and the low-pass is lower: warmer, lazier.
 */
const DUSK: Song = (() => {
  const G = chord(43, 55, 59, 62, 67);
  const DF = chord(42, 54, 57, 62, 66); // D over F sharp
  const Em = chord(40, 55, 59, 64, 67);
  const C = chord(48, 55, 60, 64, 67);
  const Am = chord(45, 57, 60, 64, 69);
  const D = chord(50, 54, 57, 62, 66);
  const GB = chord(47, 55, 59, 62, 67); // G over B
  /** The sinking phrase, again a third lower, then a climb that is left hanging on D. */
  const a: Part = {
    chords: [G, DF, Em, C, G, Em, Am, D],
    melody: [
      [83, _, _, 81, 79, _, 74, _],
      [81, _, _, _, 78, _, _, _],
      [79, _, _, 78, 76, _, 71, _],
      [76, _, _, _, 72, _, 74, _],
      [74, _, 79, _, 83, _, _, 81],
      [79, _, _, _, 76, _, _, _],
      [72, _, 76, _, 81, _, 79, 76],
      [78, _, _, _, 74, _, _, _],
    ],
  };
  /** The answer starts from the top and takes turns falling and rising, home to G by the leading note. */
  const b: Part = {
    chords: [C, GB, Am, D, Em, C, D, G],
    melody: [
      [84, _, _, 83, 79, _, 76, _],
      [74, _, 79, _, 83, _, _, _],
      [81, _, _, 79, 76, _, 72, _],
      [74, _, 78, _, 81, _, _, _],
      [83, _, _, 79, 76, _, 79, _],
      [76, _, _, 72, 76, _, 79, _],
      [81, _, _, 78, 74, _, 78, _],
      [79, _, _, _, _, _, _, _],
    ],
  };
  const voice: Voice = {
    ...HOME_VOICE,
    soft: 1300,
    echo: { steps: 2, wet: 0.3 },
    bass: [[0, 0, 2.2, 0.16]],
    harp: { wave: 'triangle', order: [0, -1, 1, 2, 3, -1, 2, 1], dur: 0.7, firm: 0.07, light: 0.05 },
    box: { dur: 1.5, peak: 0.13, ping: 12 },
    stars: [0.04, 0.16],
  };
  return song(76, 2, voice, [
    { part: a, melody: true },
    { part: b, melody: true },
    { part: a, melody: false },
    { part: b, melody: true },
  ]);
})();

/**
 * Frost Hour: B minor, a slow waltz (three beats to a bar, 90), 32 bars. It opens on two long
 * falling fourths high up (B to F sharp, G to D), bells in cold air. Everything is glassier than at
 * home: a sine harp that leaves gaps, a ping a twelfth up instead of an octave, more echo, more
 * stars, little bass. The chords are mostly the major ones of the key, so it is clear, not sad.
 */
const FROST: Song = (() => {
  const Bm = chord(47, 59, 62, 66, 71);
  const G = chord(43, 59, 62, 67, 71);
  const D = chord(50, 57, 62, 66, 69);
  const A = chord(45, 57, 61, 64, 69);
  const Em = chord(52, 59, 64, 67, 71);
  /** The falling fourths, a climb up the D chord to a held C sharp, and a second half left open on A. */
  const a: Part = {
    chords: [Bm, G, D, A, Bm, G, Em, A],
    melody: [
      [83, _, _, _, 78, _],
      [79, _, _, _, 74, _],
      [78, _, 81, _, 86, _],
      [85, _, _, _, _, _],
      [86, _, _, _, 83, _],
      [79, _, _, _, 83, _],
      [79, _, 76, _, 79, _],
      [76, _, _, _, 73, _],
    ],
  };
  /** The answer comes down from the top D in chord notes, and climbs the A chord to settle on B. */
  const b: Part = {
    chords: [G, D, Em, Bm, G, D, A, Bm],
    melody: [
      [86, _, 83, _, 79, _],
      [81, _, _, _, 78, _],
      [79, _, 76, _, 71, _],
      [74, _, _, _, 78, _],
      [79, _, 83, _, 86, _],
      [81, _, _, 78, 81, _],
      [76, _, 81, _, 85, _],
      [83, _, _, _, _, _],
    ],
  };
  const voice: Voice = {
    ...HOME_VOICE,
    soft: 2600,
    echo: { steps: 2, wet: 0.36 },
    bass: [[0, 0, 1.8, 0.11]],
    harp: { wave: 'sine', order: [0, -1, 2, 3, -1, 2], dur: 0.8, firm: 0.065, light: 0.05 },
    box: { dur: 1.6, peak: 0.12, ping: 19 },
    stars: [0.09, 0.26],
  };
  return song(90, 2, voice, [
    { part: a, melody: true },
    { part: b, melody: true },
    { part: a, melody: false },
    { part: b, melody: true },
  ]);
})();

/**
 * Midnight Tide: C minor, a slow rocking 6/8 (two beats of three steps, 44 beats a minute), 24 bars.
 * The harp rolls up and back down each bar like a wave, the bass is long and deep, and the music box
 * sits lower than in any other tune. It opens by sinking, as the moons do: G, E flat, D, and on down
 * to the G below over a bass that goes down with it (C, B flat, A flat, G). The quiet stretch comes
 * last, so each pass ends with only the waves before the tune comes back.
 */
const TIDE: Song = (() => {
  const Cm = chord(48, 55, 60, 63, 67);
  const Bb = chord(46, 53, 58, 62, 65);
  const Ab = chord(44, 56, 60, 63, 68);
  const Gm = chord(43, 55, 58, 62, 67);
  const Eb = chord(51, 55, 58, 63, 67);
  const Fm = chord(41, 53, 56, 60, 65);
  /** Down to the bottom in four bars, then the wave comes back up and is left on B flat. */
  const a: Part = {
    chords: [Cm, Bb, Ab, Gm, Cm, Bb, Ab, Bb],
    melody: [
      [79, _, _, 75, _, 74],
      [74, _, _, 70, _, _],
      [75, _, _, 72, _, 70],
      [70, _, _, 67, _, _],
      [72, _, 75, 79, _, _],
      [77, _, _, 74, _, 70],
      [72, _, 75, 80, _, 79],
      [77, _, _, 74, _, _],
    ],
  };
  /** The answer, a little warmer (A flat, E flat), rocks between two notes a bar and settles on C. */
  const b: Part = {
    chords: [Ab, Eb, Fm, Cm, Ab, Eb, Bb, Cm],
    melody: [
      [75, _, _, 80, _, 79],
      [79, _, _, 75, _, _],
      [77, _, _, 80, _, 77],
      [75, _, _, 72, _, _],
      [72, _, 75, 80, _, _],
      [79, _, _, 75, _, 70],
      [74, _, _, 77, _, 74],
      [72, _, _, _, _, _],
    ],
  };
  const voice: Voice = {
    ...HOME_VOICE,
    trim: 1.1, // low notes are quiet on a phone's speaker
    soft: 1100,
    echo: { steps: 2, wet: 0.32 },
    bass: [[0, 0, 2.6, 0.17]],
    harp: { wave: 'triangle', order: [0, 1, 2, 3, 2, 1], dur: 0.8, firm: 0.07, light: 0.045 },
    box: { dur: 1.8, peak: 0.13, ping: 12 },
    stars: [0.03, 0.1],
  };
  return song(44, 3, voice, [
    { part: a, melody: true },
    { part: b, melody: true },
    { part: a, melody: false },
  ]);
})();

/**
 * Ember Watch: D minor, 88, 32 bars. A watchman's call opens it, the same note twice and a leap up
 * (A, A, D), over a harp that ticks to and fro instead of flowing and a soft low thump like a slow
 * heartbeat. The tension is small and always let go: the first half stops on an A chord that hasn't
 * made up its mind (D where its C sharp should be), the second ends on the C sharp itself, and the
 * answer takes it home by way of warm B flat and F.
 */
const EMBER: Song = (() => {
  const Dm = chord(50, 53, 57, 62, 65);
  const Gm = chord(43, 55, 58, 62, 67);
  const Asus = chord(45, 52, 57, 62, 64);
  const A = chord(45, 52, 57, 61, 64);
  const Bb = chord(46, 53, 58, 62, 65);
  const F = chord(41, 53, 57, 60, 65);
  /** The call, the call again lower, then from B flat, and a climb that stops on the leading note. */
  const a: Part = {
    chords: [Dm, Gm, Dm, Asus, Bb, F, Gm, A],
    melody: [
      [81, 81, _, 86, _, _, 84, _],
      [82, _, _, _, 79, _, _, _],
      [77, 77, _, 81, _, _, 79, _],
      [76, _, _, _, 74, _, 76, _],
      [77, 77, _, 82, _, _, 81, _],
      [81, _, 77, _, 72, _, _, _],
      [74, _, 79, _, 82, _, 81, 79],
      [76, _, _, _, 73, _, _, _],
    ],
  };
  /** The answer: the C sharp steps up to D over B flat, not the D minor it expected, and comes home at the end. */
  const b: Part = {
    chords: [Bb, F, Gm, Dm, Bb, F, A, Dm],
    melody: [
      [74, _, 77, _, 82, _, 81, _],
      [84, _, _, 81, 77, _, _, _],
      [79, _, 82, _, 86, _, 84, 82],
      [81, _, _, _, 77, _, _, _],
      [82, _, _, 81, 77, _, 74, _],
      [72, _, 77, _, 81, _, _, _],
      [79, _, 76, _, 73, _, 76, _],
      [74, _, _, _, _, _, _, _],
    ],
  };
  const voice: Voice = {
    ...HOME_VOICE,
    soft: 1400,
    bass: [[0, 0, 1.6, 0.15]],
    harp: { wave: 'triangle', order: [0, 2, 1, 2, 0, 2, 3, 2], dur: 0.4, firm: 0.065, light: 0.045 },
    stars: [0.04, 0.14],
    drum: { thump: [0.11, 0, 0, 0, 0, 0.06, 0, 0], tick: [0, 0, 0, 0, 0, 0, 0, 0] },
  };
  return song(88, 2, voice, [
    { part: a, melody: true },
    { part: b, melody: true },
    { part: a, melody: false },
    { part: b, melody: true },
  ]);
})();

/**
 * First Light: the night's key turned major, D, at 80, 32 bars. It opens hushed on a D chord with no
 * third in it, the music box low and sparse: three notes that climb and stop (D, E, then D E F, the
 * minor third of Ember Watch's key), over chords still borrowed from the night (B flat, G minor).
 * Then the climb: the bass goes up a step a bar (E, F sharp, G, A, B, C sharp) and the tune with it,
 * to its top note and a held leading note. The sun comes over with the same three notes, now D E F
 * sharp, and the last third of the tune is plain warm D major. Its quiet stretch comes last and in
 * the major: the harp and a few late stars in the light, before the dark opening comes round again.
 */
const LIGHT: Song = (() => {
  const Ds = chord(50, 57, 62, 64, 69); // D with an E where its third should be: neither minor nor major
  const Bb = chord(46, 53, 58, 62, 65);
  const As = chord(45, 52, 57, 62, 64); // A that hasn't made up its mind, as in Ember Watch
  const Gm = chord(43, 55, 58, 62, 67);
  const C = chord(48, 55, 60, 64, 67);
  const Em = chord(40, 55, 59, 64, 67);
  const DF = chord(42, 54, 57, 62, 66); // D over F sharp
  const G = chord(43, 55, 59, 62, 67);
  const A = chord(45, 57, 61, 64, 69);
  const Bm = chord(47, 59, 62, 66, 71);
  const AC = chord(49, 57, 61, 64, 69); // A over C sharp
  const GD = chord(50, 55, 59, 62, 67); // G over D: the bass is home before the harmony is
  const D = chord(50, 57, 62, 66, 69);
  /** Before dawn: the three notes reach a little further each time (E, F, then up to A) and are left on the open A chord. */
  const a: Part = {
    chords: [Ds, Ds, Bb, As, Ds, Gm, C, As],
    melody: [
      [74, _, 76, _, _, _, _, _],
      [_, _, _, _, 69, _, _, _],
      [74, _, 76, _, 77, _, _, _],
      [76, _, _, _, _, _, _, _],
      [74, _, 76, _, 81, _, _, _],
      [79, _, _, _, 74, _, _, _],
      [72, _, 76, _, 79, _, _, _],
      [81, _, _, _, 76, _, _, _],
    ],
  };
  /** The climb: a chord climbed every other bar, each from higher up, to the top E; then down the A chord from its C sharp. */
  const b: Part = {
    chords: [Em, DF, G, A, Bm, AC, GD, A],
    melody: [
      [76, _, 79, _, 83, _, _, _],
      [81, _, _, _, 74, _, 76, _],
      [79, _, 83, _, 86, _, _, _],
      [85, _, _, _, 81, _, 83, _],
      [86, _, _, 83, 86, _, 88, _],
      [88, _, _, _, 85, _, 81, _],
      [79, _, 83, _, 86, _, _, _],
      [85, _, _, _, 81, _, 76, _],
    ],
  };
  /** Sunrise: the three notes with their F sharp at last and on up to A, then an easy song that comes home to D. */
  const c: Part = {
    chords: [D, G, DF, A, Bm, G, A, D],
    melody: [
      [74, _, 76, _, 78, _, 81, _],
      [83, _, _, _, 79, _, _, _],
      [78, _, 81, _, 86, _, _, _],
      [85, _, _, 83, 81, _, _, _],
      [86, _, _, 83, 78, _, 83, _],
      [79, _, 83, _, 86, _, 83, _],
      [81, _, _, 76, 81, _, 85, _],
      [86, _, _, _, 81, _, 78, _],
    ],
  };
  const voice: Voice = {
    ...HOME_VOICE,
    soft: 1600,
    echo: { steps: 2, wet: 0.3 },
    // A long root, and a light touch an octave up that leans into the next bar.
    bass: [
      [0, 0, 2.4, 0.16],
      [6, 12, 0.6, 0.04],
    ],
    // Two steps up, a breath, and up again from one note higher: every bar rises.
    harp: { wave: 'triangle', order: [0, 1, 2, -1, 1, 2, 3, -1], dur: 0.7, firm: 0.065, light: 0.05 },
    box: { dur: 1.5, peak: 0.13, ping: 12 },
    stars: [0.04, 0.18],
  };
  return song(80, 2, voice, [
    { part: a, melody: true },
    { part: b, melody: true },
    { part: c, melody: true },
    { part: c, melody: false },
  ]);
})();

/**
 * The match tune: A major, 32 bars, the liveliest of the family. A skipping figure opens it, straight
 * up the A chord and off the beat (E A, C sharp, B A), and comes back two bars later; under it the
 * harp never rests, the bass bounces between octaves, and a soft thump and tick keep time. Its quiet
 * stretch keeps the beat going with the music box out.
 */
const MATCH_FORM: { part: Part; melody: boolean }[] = (() => {
  const A = chord(45, 57, 61, 64, 69);
  const D = chord(50, 57, 62, 66, 69);
  const E = chord(40, 56, 59, 64, 68);
  const Fm = chord(42, 57, 61, 66, 69); // F sharp minor
  const Bm = chord(47, 59, 62, 66, 71);
  const AC = chord(49, 57, 61, 64, 69); // A over C sharp
  /** The skip, twice, then a busier second half that climbs to a high E and waits there. */
  const a: Part = {
    chords: [A, D, A, E, Fm, D, Bm, E],
    melody: [
      [76, 81, _, 85, _, 83, 81, _],
      [78, _, 81, _, 78, _, _, _],
      [76, 81, _, 85, _, 83, 81, _],
      [83, _, 80, _, 76, _, _, _],
      [81, _, 78, 81, _, 85, _, 81],
      [86, _, _, 81, 78, _, _, _],
      [83, _, 78, 83, _, 86, _, 83],
      [80, _, 83, _, 88, _, _, _],
    ],
  };
  /** The answer: a run down from the top, each bar of running answered by a bar that climbs a chord, home to A. */
  const b: Part = {
    chords: [D, AC, Bm, E, Fm, D, E, A],
    melody: [
      [86, _, 85, 83, _, 81, 78, _],
      [76, _, 81, _, 85, _, _, _],
      [83, _, 81, 78, _, 74, 78, _],
      [76, _, 80, _, 83, _, _, _],
      [85, _, 81, 78, _, 81, 85, _],
      [86, _, _, 81, 78, _, 74, _],
      [76, _, 80, 83, _, 80, 83, _],
      [81, _, _, _, 76, _, _, _],
    ],
  };
  return [
    { part: a, melody: true },
    { part: b, melody: true },
    { part: a, melody: false },
    { part: b, melody: true },
  ];
})();
const MATCH_VOICE: Voice = {
  trim: 0.9, // more notes a second than the others, so each a little quieter
  soft: 1800,
  echo: { steps: 3, wet: 0.24 },
  bass: [
    [0, 0, 0.9, 0.15],
    [3, 12, 0.4, 0.05],
    [4, 0, 0.7, 0.1],
    [6, 12, 0.4, 0.05],
  ],
  harp: { wave: 'triangle', order: [0, 2, 3, 2, 1, 2, 3, 2], dur: 0.35, firm: 0.065, light: 0.05 },
  box: { dur: 1, peak: 0.12, ping: 12 },
  stars: [0.04, 0.14],
  drum: { thump: [0.12, 0, 0, 0, 0.08, 0, 0, 0], tick: [0, 0, 0.025, 0, 0, 0, 0.025, 0] },
};
/** Take Turns: there is time to think, so an easy 100. */
const MATCH = song(100, 2, MATCH_VOICE, MATCH_FORM);
/** Race and Scramble: the same tune at 120, its notes shorter to match and a light extra tick before each beat. */
const MATCH_FAST = song(
  120,
  2,
  {
    ...MATCH_VOICE,
    harp: { ...MATCH_VOICE.harp, dur: 0.3 },
    box: { dur: 0.85, peak: 0.12, ping: 12 },
    drum: { thump: MATCH_VOICE.drum!.thump, tick: [0, 0, 0.025, 0.012, 0, 0, 0.025, 0.012] },
  },
  MATCH_FORM,
);

const SONGS = {
  home: HOME,
  dusk: DUSK,
  frost: FROST,
  tide: TIDE,
  ember: EMBER,
  light: LIGHT,
  match: MATCH,
  'match-fast': MATCH_FAST,
};
/** The tunes: `home`, one for each world of the single-player game, and the match tune at its two speeds. */
export type SongId = keyof typeof SONGS;

/** How often the scheduler wakes (ms), and how far ahead of the audio clock it writes notes (s). */
const TICK_MS = 100;
const AHEAD = 0.35;
/** The music's volume next to the effects' 0.55: it sits under them. */
const LEVEL = 0.3;
/** The echo's delay line is a second long, so no echo comes later than that (the home tune's three steps are a little more, and always were cut to it). */
const ECHO_MAX = 1;

/** The nodes of one stretch of playing one tune: stopping fades and drops them, starting again makes new ones. */
interface Run {
  song: Song;
  out: GainNode;
  soft: BiquadFilterNode;
  echo: DelayNode;
  wet: GainNode;
}

/**
 * Background music, made on the fly with Web Audio like the sound effects: calm tunes for a music box
 * over a soft harp and bass, with a star twinkling now and then (those are random, so no two passes
 * are quite the same). Which tune is `setSong`'s to say. It has its own switch (Music) and its own
 * volume, apart from Sound.
 *
 * A timer wakes ten times a second and writes the notes of the next third of a second onto the audio
 * clock, which keeps the beat steady however busy the page is. It runs only while the setting is on,
 * the player has tapped once (browsers allow audio only then) and the page is showing.
 */
export class Music {
  private on = true;
  private unlocked = false;
  private timer: number | null = null;
  private run: Run | null = null;
  private songId: SongId = 'home';
  /** Where the tune is: the next step to write, and its time on the audio clock. */
  private step = 0;
  private nextTime = 0;

  constructor(private sfx: Sfx) {
    document.addEventListener('visibilitychange', () => this.sync());
  }

  /** The Music setting. */
  setEnabled(on: boolean) {
    this.on = on;
    this.sync();
  }

  /** After a tap (browsers allow audio only then): the first one starts the music if the setting is on. */
  unlock() {
    this.unlocked = true;
    this.sync();
  }

  /**
   * Which tune plays. Asking for the one that is already set does nothing, so a screen can say it
   * every time it opens. While the music plays, the old tune fades out over most of a second and the
   * new one starts from its first bar under the end of that fade; while it doesn't (switched off, no
   * tap yet, page hidden), this is only remembered for when it starts.
   */
  setSong(id: SongId) {
    if (id === this.songId) return;
    this.songId = id;
    this.step = 0;
    const ctx = this.sfx.context;
    if (this.timer === null || !ctx) return;
    if (this.run) this.close(ctx, this.run, 0.2);
    this.run = this.open(ctx, 0.3, 0.35);
  }

  /** Starts or stops so that the music plays exactly when it should; does nothing if it already is. */
  private sync() {
    const want = this.on && this.unlocked && !document.hidden;
    if (want && this.timer === null) this.start();
    else if (!want && this.timer !== null) this.stop();
  }

  private start() {
    const ctx = this.sfx.context;
    if (!ctx) return; // no audio on this browser (or the effects haven't made it yet): the next tap tries again
    if (ctx.state !== 'running') void ctx.resume(); // back from a hidden page, say (or iOS's 'interrupted')
    // Pick the tune up at the start of the bar it stopped in.
    this.step -= this.step % SONGS[this.songId].steps;
    this.run = this.open(ctx, 1.2, 0.08);
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  /** Fades out; the few notes already written die away under the fade, then the nodes are dropped. */
  private stop() {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    const run = this.run;
    const ctx = this.sfx.context;
    this.run = null;
    if (run && ctx) this.close(ctx, run, 0.12);
  }

  /**
   * The nodes for the current tune, its volume rising over `fadeIn` seconds, and the tune's next
   * step set to sound `lead` seconds from now.
   */
  private open(ctx: AudioContext, fadeIn: number, lead: number): Run {
    const song = SONGS[this.songId];
    const v = song.voice;
    const now = ctx.currentTime;
    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, now);
    out.gain.exponentialRampToValueAtTime(LEVEL * v.trim, now + fadeIn);
    out.connect(ctx.destination);
    // The harp and bass go through a low-pass to take the edge off; the music box gets one soft echo.
    const soft = ctx.createBiquadFilter();
    soft.type = 'lowpass';
    soft.frequency.value = v.soft;
    soft.connect(out);
    const echo = ctx.createDelay(ECHO_MAX);
    echo.delayTime.value = Math.min(ECHO_MAX, stepTime(song) * v.echo.steps);
    const wet = ctx.createGain();
    wet.gain.value = v.echo.wet;
    echo.connect(wet).connect(out);
    this.nextTime = now + lead;
    return { song, out, soft, echo, wet };
  }

  /**
   * Fades a run out and then drops its nodes. `fade` is the time (s) the volume takes to fall to
   * about a third; after four of them nothing is left to hear.
   */
  private close(ctx: AudioContext, run: Run, fade: number) {
    const now = ctx.currentTime;
    // Hold the volume where it is (mid fade-in, maybe) and fade from there (Firefox lacks the hold: pin the value instead).
    const g = run.out.gain;
    if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(now);
    else {
      const v = g.value;
      g.cancelScheduledValues(now);
      g.setValueAtTime(v, now);
    }
    g.setTargetAtTime(0, now, fade);
    window.setTimeout(() => {
      run.out.disconnect();
      run.soft.disconnect();
      run.echo.disconnect();
      run.wet.disconnect();
    }, 1500);
  }

  /** Writes every step that falls within the next `AHEAD` seconds. */
  private tick() {
    const ctx = this.sfx.context;
    const run = this.run;
    if (!ctx || !run || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    // The timer was held up (a long frame, a sleeping tab): go on from now, don't rattle off the backlog.
    if (this.nextTime < now) this.nextTime = now + 0.05;
    const { song } = run;
    while (this.nextTime < now + AHEAD) {
      this.playStep(ctx, run, this.step, this.nextTime);
      this.step = (this.step + 1) % (song.bars.length * song.steps);
      this.nextTime += stepTime(song);
    }
  }

  private playStep(ctx: AudioContext, run: Run, step: number, t: number) {
    const { song } = run;
    const v = song.voice;
    const i = step % song.steps;
    const { chord, melody } = song.bars[Math.floor(step / song.steps)];
    for (const [at, up, dur, peak] of v.bass) if (at === i) this.note(ctx, run.soft, hz(chord.bass + up), t, dur, peak, 'triangle');
    // Harp: at most one chord note per step, the first of each beat a little firmer.
    const h = v.harp.order[i];
    if (h >= 0) this.note(ctx, run.soft, hz(chord.harp[h]), t, v.harp.dur, i % song.beat ? v.harp.light : v.harp.firm, v.harp.wave);
    // Music box: a sine with a quick bright ping above it, no two notes quite as loud as each other.
    const m = melody ? melody[i] : 0;
    if (m) {
      const loud = v.box.peak * (0.85 + Math.random() * 0.3);
      this.note(ctx, run.out, hz(m), t, v.box.dur, loud, 'sine', run.echo);
      this.note(ctx, run.out, hz(m + v.box.ping), t, 0.25, loud * 0.3, 'sine');
    }
    // A star: now and then (more often while the music box rests) a high chord note, off the beat.
    if (i % song.beat !== 0 && Math.random() < v.stars[melody ? 0 : 1]) {
      const star = chord.harp[1 + Math.floor(Math.random() * 3)] + 24;
      this.note(ctx, run.out, hz(star), t, 0.9, 0.035, 'sine', run.echo);
    }
    if (v.drum?.thump[i]) this.thump(ctx, run.out, t, v.drum.thump[i]);
    if (v.drum?.tick[i]) this.tickSound(ctx, run.out, t, v.drum.tick[i]);
  }

  /** One note: an oscillator with a quick attack that dies away over `dur` seconds, then frees itself. */
  private note(ctx: AudioContext, to: AudioNode, freq: number, t: number, dur: number, peak: number, type: OscillatorType, also?: AudioNode) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(to);
    if (also) g.connect(also);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  /** The drum's low voice: a sine that drops an octave as it dies, more felt than heard. */
  private thump(ctx: AudioContext, to: AudioNode, t: number, peak: number) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.setValueAtTime(130, t);
    osc.frequency.exponentialRampToValueAtTime(65, t + 0.12);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    osc.connect(g).connect(to);
    osc.start(t);
    osc.stop(t + 0.22);
  }

  /** The drum's high voice: a wisp of the effects' noise, only its top, like a brushed cymbal far away. */
  private tickSound(ctx: AudioContext, to: AudioNode, t: number, peak: number) {
    const buf = this.sfx.noiseBuffer;
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 6500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    src.connect(f).connect(g).connect(to);
    src.start(t, Math.random() * 0.5);
    src.stop(t + 0.07);
  }
}
