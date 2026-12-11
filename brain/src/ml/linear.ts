// Tiny online-learning linear models (no libraries). They update on every new label, forever.
//   LogReg  — binary probability (importance)
//   Softmax — multi-class (intent router)
// AdaGrad + L2. Weights live in the Durable Object's SQLite as base64 Float32Arrays (a few KB–40 KB).

import type { Store } from '../store';
import type { Sparse } from './features';

function toB64(a: Float32Array): string {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(s: string, len: number): Float32Array {
  try {
    const bin = atob(s);
    if (bin.length !== len * 4) return new Float32Array(len);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Float32Array(bytes.buffer);
  } catch {
    return new Float32Array(len);
  }
}

/** Progressive validation: every label is first used to TEST the model, then to train it. */
export interface Metrics {
  n: number; // labels seen
  acc: number; // EMA accuracy
  loss: number; // EMA log-loss
  updatedAt: number;
}

const EMA = 0.05;
const newMetrics = (): Metrics => ({ n: 0, acc: 0.5, loss: Math.log(2), updatedAt: 0 });

interface Saved {
  w: string;
  g: string;
  m: Metrics;
  dims: number;
  k: number;
}

abstract class Linear {
  protected w: Float32Array;
  protected g: Float32Array;
  metrics: Metrics;

  constructor(
    protected key: string,
    readonly dims: number,
    readonly k: number,
    saved?: Saved | null,
  ) {
    const len = dims * k;
    const ok = saved && saved.dims === dims && saved.k === k;
    this.w = ok ? fromB64(saved.w, len) : new Float32Array(len);
    this.g = ok ? fromB64(saved.g, len) : new Float32Array(len);
    this.metrics = ok ? saved.m : newMetrics();
  }

  save(store: Store) {
    const s: Saved = { w: toB64(this.w), g: toB64(this.g), m: this.metrics, dims: this.dims, k: this.k };
    store.setKV(`model:${this.key}`, s);
  }

  protected step(i: number, grad: number, lr: number, l2: number) {
    const gr = grad + l2 * this.w[i];
    this.g[i] += gr * gr;
    this.w[i] -= (lr * gr) / (Math.sqrt(this.g[i]) + 1e-6);
  }

  protected track(correct: boolean, loss: number) {
    const m = this.metrics;
    m.n += 1;
    const a = m.n < 20 ? 1 / m.n : EMA; // faster warm-up
    m.acc += a * ((correct ? 1 : 0) - m.acc);
    m.loss += a * (Math.min(loss, 5) - m.loss);
    m.updatedAt = Date.now();
  }
}

export class LogReg extends Linear {
  static load(store: Store, key: string, dims = 4096) {
    return new LogReg(key, dims, 1, store.getKV<Saved | null>(`model:${key}`, null));
  }

  predict(x: Sparse): number {
    let z = 0;
    for (let j = 0; j < x.idx.length; j++) z += this.w[x.idx[j]] * x.val[j];
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  }

  /** Learn one example. y in [0,1], weight = how much to trust this label. Returns prediction before learning. */
  update(x: Sparse, y: number, weight = 1, lr = 0.3, l2 = 1e-4): number {
    const p = this.predict(x);
    if (weight >= 0.3) this.track((p >= 0.5) === (y >= 0.5), -(y * Math.log(p + 1e-9) + (1 - y) * Math.log(1 - p + 1e-9)));
    const err = (p - y) * weight;
    for (let j = 0; j < x.idx.length; j++) this.step(x.idx[j], err * x.val[j], lr, l2);
    return p;
  }

  /** Trusted enough to act without the LLM? */
  confident(minN = 60, minAcc = 0.78) {
    return this.metrics.n >= minN && this.metrics.acc >= minAcc;
  }
}

export class Softmax extends Linear {
  constructor(key: string, dims: number, readonly classes: readonly string[], saved?: Saved | null) {
    super(key, dims, classes.length, saved);
  }

  static load(store: Store, key: string, classes: readonly string[], dims = 2048) {
    return new Softmax(key, dims, classes, store.getKV<Saved | null>(`model:${key}`, null));
  }

  probs(x: Sparse): number[] {
    const z = new Array<number>(this.k).fill(0);
    for (let c = 0; c < this.k; c++) {
      const off = c * this.dims;
      for (let j = 0; j < x.idx.length; j++) z[c] += this.w[off + x.idx[j]] * x.val[j];
    }
    const max = Math.max(...z);
    const e = z.map((v) => Math.exp(v - max));
    const sum = e.reduce((a, b) => a + b, 0);
    return e.map((v) => v / sum);
  }

  predict(x: Sparse): { label: string; p: number } {
    const p = this.probs(x);
    let best = 0;
    for (let c = 1; c < p.length; c++) if (p[c] > p[best]) best = c;
    return { label: this.classes[best], p: p[best] };
  }

  update(x: Sparse, label: string, weight = 1, lr = 0.3, l2 = 1e-4) {
    const y = this.classes.indexOf(label);
    if (y < 0) return;
    const p = this.probs(x);
    let best = 0;
    for (let c = 1; c < p.length; c++) if (p[c] > p[best]) best = c;
    if (weight >= 0.5) this.track(best === y, -Math.log(p[y] + 1e-9));
    for (let c = 0; c < this.k; c++) {
      const err = (p[c] - (c === y ? 1 : 0)) * weight;
      const off = c * this.dims;
      for (let j = 0; j < x.idx.length; j++) this.step(off + x.idx[j], err * x.val[j], lr, l2);
    }
  }

  confident(minN = 80, minAcc = 0.8) {
    return this.metrics.n >= minN && this.metrics.acc >= minAcc;
  }
}

/** Online linear regression (squared loss, AdaGrad) — used by the mood model. Metric: EMA of absolute error. */
export class LinReg extends Linear {
  static load(store: Store, key: string, dims = 256) {
    return new LinReg(key, dims, 1, store.getKV<Saved | null>(`model:${key}`, null));
  }

  predict(x: Sparse): number {
    let z = 0;
    for (let j = 0; j < x.idx.length; j++) z += this.w[x.idx[j]] * x.val[j];
    return z;
  }

  update(x: Sparse, y: number, weight = 1, lr = 0.1, l2 = 1e-3): number {
    const p = this.predict(x);
    const err = p - y;
    // acc slot stores "within 1 point" rate, loss slot stores absolute error.
    this.track(Math.abs(err) <= 1, Math.abs(err));
    for (let j = 0; j < x.idx.length; j++) this.step(x.idx[j], err * weight * x.val[j], lr, l2);
    return p;
  }

  confident(minN = 14, maxMae = 0.9) {
    return this.metrics.n >= minN && this.metrics.loss <= maxMae;
  }
}
