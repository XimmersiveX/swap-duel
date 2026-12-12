import type { Ticker } from 'pixi.js';

export type Ease = (t: number) => number;

export const ease = {
  linear: (t: number) => t,
  outQuad: (t: number) => 1 - (1 - t) * (1 - t),
  inQuad: (t: number) => t * t,
  inOutQuad: (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  outBack: (t: number) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
  },
  outElastic: (t: number) =>
    t === 0 || t === 1 ? t : 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1,
  outBounce: (t: number) => {
    const n1 = 7.5625;
    const d1 = 2.75;
    if (t < 1 / d1) return n1 * t * t;
    if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
    if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
    return n1 * (t -= 2.625 / d1) * t + 0.984375;
  },
};

interface Job {
  elapsed: number;
  delay: number;
  duration: number;
  step: (t: number) => void;
  done: () => void;
}

/**
 * A small tween runner on the Pixi ticker. Every tween is a promise; `cancel` drops them all, and a
 * dropped tween's promise never settles, so whatever awaits it stops where it is (see `until`).
 */
export class Tweens {
  private jobs: Job[] = [];
  /** Waits started with `until`, released by the next cancel. */
  private waits = new Set<() => void>();
  /** Goes up with each cancel, so an update in progress stops at once too. */
  private gen = 0;
  /** Speeds everything up (or down): 1 is normal. */
  speed = 1;
  /** Time on this runner's clock, ms: it runs at `speed`, so tweens started on it keep to it. */
  now = 0;

  constructor(ticker: Ticker) {
    ticker.add((t) => this.update(t.deltaMS));
  }

  /** Runs step(t) with t from 0 to 1 (eased) over duration ms after delay ms. */
  run(duration: number, step: (t: number) => void, opts: { delay?: number; ease?: Ease } = {}): Promise<void> {
    const e = opts.ease ?? ease.outQuad;
    return new Promise((resolve) => {
      this.jobs.push({
        elapsed: 0,
        delay: opts.delay ?? 0,
        duration: Math.max(1, duration),
        step: (t) => step(e(t)),
        done: resolve,
      });
    });
  }

  /** Tweens numeric properties of an object to the given values. */
  to(
    target: object,
    props: Record<string, number>,
    duration: number,
    opts: { delay?: number; ease?: Ease } = {},
  ): Promise<void> {
    let from: Record<string, number> | null = null;
    const keys = Object.keys(props);
    const obj = target as Record<string, number>;
    return this.run(
      duration,
      (t) => {
        if (!from) {
          from = {};
          for (const k of keys) from[k] = obj[k];
        }
        for (const k of keys) obj[k] = from[k] + (props[k] - from[k]) * t;
      },
      opts,
    );
  }

  wait(ms: number): Promise<void> {
    return this.run(ms, () => {}, { delay: 0 });
  }

  /**
   * Settles with `p` (its value), or at the next cancel (undefined), whichever comes first: for waiting
   * from outside on something built of tweens, which a cancel would otherwise leave hanging.
   */
  until<T>(p: Promise<T>): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const go = (v?: T) => {
        this.waits.delete(go);
        resolve(v);
      };
      this.waits.add(go);
      p.then(go, (err) => {
        this.waits.delete(go);
        reject(err);
      });
    });
  }

  /** Drops every tween at once, unfinished: none steps again, and none resolves; waits from `until` end. */
  cancel() {
    this.jobs = [];
    this.gen++;
    const waits = [...this.waits];
    this.waits.clear();
    for (const go of waits) go();
  }

  private update(dt: number) {
    const step = dt * this.speed;
    this.now += step;
    if (!this.jobs.length) return;
    // Swap the list out first: a step or done callback may start new tweens, which land in the new list.
    const jobs = this.jobs;
    this.jobs = [];
    const gen = this.gen;
    for (const j of jobs) {
      // A step cancelled them all (its board was left): the rest are dropped with it.
      if (gen !== this.gen) return;
      if (j.delay > 0) {
        j.delay -= step;
        if (j.delay > 0) {
          this.jobs.push(j);
          continue;
        }
        j.elapsed = -j.delay;
        j.delay = 0;
      } else j.elapsed += step;
      const t = Math.min(1, j.elapsed / j.duration);
      try {
        j.step(t);
      } catch (err) {
        // A broken tween (say, its sprite was destroyed) ends itself; the others carry on.
        console.error(err);
        j.done();
        continue;
      }
      if (gen !== this.gen) return;
      if (t >= 1) j.done();
      else this.jobs.push(j);
    }
  }
}
