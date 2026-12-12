import { Container, Sprite, type Texture, type Ticker } from 'pixi.js';

interface Particle {
  s: Sprite;
  vx: number;
  vy: number;
  life: number;
  max: number;
  spin: number;
  gravity: number;
  scale0: number;
  scale1: number;
  drag: number;
  alpha: number;
  free: boolean;
}

export interface EmitOpts {
  count?: number;
  speed?: number;
  life?: number;
  tint?: number;
  scale?: number;
  endScale?: number;
  gravity?: number;
  spread?: number;
  angle?: number;
  add?: boolean;
  drag?: number;
  /** Starting opacity (1 if not given). */
  alpha?: number;
  /** How fast it may turn, in radians per second either way (10 if not given; 0 keeps it upright). */
  spin?: number;
  /** Scatters the starting points this far around the origin. */
  radius?: number;
  /** Not held in by the fence (see Particles.fence). */
  free?: boolean;
}

/** A light particle system: sprites with velocity, gravity, spin and fade. */
export class Particles {
  readonly layer = new Container();
  private list: Particle[] = [];
  private pool: Sprite[] = [];
  /**
   * Where the particles belong (in the layer's own space): one that drifts out past the left, right or
   * bottom line fades away within `soft` of it. Above is open. Null for no fence.
   */
  fence: { left: number; right: number; bottom: number; soft: number } | null = null;
  /** Speeds them all up (or down): 1 is normal. */
  speed = 1;

  constructor(ticker: Ticker) {
    ticker.add((t) => this.update((t.deltaMS / 1000) * this.speed));
  }

  /** Takes every particle off at once. */
  clear() {
    for (const p of this.list) {
      this.layer.removeChild(p.s);
      this.pool.push(p.s);
    }
    this.list = [];
  }

  emit(tex: Texture, x: number, y: number, o: EmitOpts = {}) {
    const n = o.count ?? 8;
    for (let i = 0; i < n; i++) {
      const s = this.pool.pop() ?? new Sprite();
      s.texture = tex;
      s.anchor.set(0.5);
      const off = o.radius ? Math.random() * o.radius : 0;
      const offA = Math.random() * Math.PI * 2;
      s.position.set(x + Math.cos(offA) * off, y + Math.sin(offA) * off);
      s.tint = o.tint ?? 0xffffff;
      s.blendMode = o.add ? 'add' : 'normal';
      s.alpha = o.alpha ?? 1;
      s.rotation = o.spin === 0 ? 0 : Math.random() * Math.PI * 2;
      const a = (o.angle ?? 0) + (Math.random() - 0.5) * (o.spread ?? Math.PI * 2);
      const v = (o.speed ?? 200) * (0.45 + Math.random() * 0.75);
      const scale0 = (o.scale ?? 0.2) * (0.6 + Math.random() * 0.6);
      s.scale.set(scale0);
      this.layer.addChild(s);
      const life = (o.life ?? 0.6) * (0.7 + Math.random() * 0.6);
      this.list.push({
        s,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life,
        max: life,
        spin: (Math.random() - 0.5) * (o.spin ?? 10),
        gravity: o.gravity ?? 600,
        scale0,
        scale1: o.endScale ?? 0,
        drag: o.drag ?? 0.9,
        alpha: o.alpha ?? 1,
        free: o.free ?? false,
      });
    }
  }

  private update(dt: number) {
    if (!this.list.length) return;
    const keep: Particle[] = [];
    for (const p of this.list) {
      p.life -= dt;
      if (p.life <= 0) {
        this.layer.removeChild(p.s);
        this.pool.push(p.s);
        continue;
      }
      const k = p.life / p.max;
      p.vy += p.gravity * dt;
      const drag = p.drag ** (dt * 10);
      p.vx *= drag;
      p.vy *= drag;
      p.s.x += p.vx * dt;
      p.s.y += p.vy * dt;
      p.s.rotation += p.spin * dt;
      p.s.alpha = Math.min(1, k * 2) * p.alpha;
      if (this.fence && !p.free) {
        const over = Math.max(this.fence.left - p.s.x, p.s.x - this.fence.right, p.s.y - this.fence.bottom);
        if (over > 0) p.s.alpha *= Math.max(0, 1 - over / this.fence.soft);
      }
      p.s.scale.set(p.scale1 + (p.scale0 - p.scale1) * k);
      keep.push(p);
    }
    this.list = keep;
  }
}
