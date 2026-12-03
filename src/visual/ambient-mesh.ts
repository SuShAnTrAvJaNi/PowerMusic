// Z0 layer: four drifting OKLCH orbs on a canvas. Drawing is skipped while the canvas is hidden,
// and the motion is frozen when the user prefers reduced motion.
import { DEFAULT_PALETTE, ORB_COUNT } from './palette';
import { clampMeshLightness, oklchToRgb, type Oklch, type Rgb } from './oklch';

const BASE: Rgb = [0.04, 0.05, 0.08];
const ORB_SPEED = [0.00031, 0.00023, 0.00037, 0.00027] as const;
const ORB_PHASE = [0, 1.7, 3.1, 4.6] as const;

export interface AmbientMeshOptions {
  reducedMotion: boolean;
}

export class AmbientMesh {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly reducedMotion: boolean;
  private palette: Oklch[] = DEFAULT_PALETTE.map((colour) => clampMeshLightness(colour));
  private frame: number | null = null;
  private running = false;
  private width = 0;
  private height = 0;

  constructor(canvas: HTMLCanvasElement, options: AmbientMeshOptions) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is not available for the ambient mesh');
    this.canvas = canvas;
    this.context = context;
    this.reducedMotion = options.reducedMotion;
    this.resize();
  }

  setPalette(colours: readonly Oklch[]): void {
    const padded = Array.from({ length: ORB_COUNT }, (_, index) => colours[index] ?? DEFAULT_PALETTE[index]!);
    this.palette = padded.map((colour) => clampMeshLightness(colour));
    if (!this.running) this.draw(0);
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(1, Math.round(rect.width * ratio));
    this.height = Math.max(1, Math.round(rect.height * ratio));
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    if (!this.running) this.draw(0);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    if (this.reducedMotion) {
      this.draw(0);
      return;
    }
    this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  stop(): void {
    this.running = false;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private tick(time: number): void {
    if (!this.running) return;
    this.draw(time);
    this.frame = requestAnimationFrame((next) => this.tick(next));
  }

  private draw(time: number): void {
    const { context: ctx, width, height } = this;
    ctx.fillStyle = `rgb(${BASE[0] * 255} ${BASE[1] * 255} ${BASE[2] * 255})`;
    ctx.fillRect(0, 0, width, height);

    const radius = Math.max(width, height) * 0.7;
    this.palette.forEach((colour, index) => {
      const speed = ORB_SPEED[index] ?? 0.0003;
      const phase = ORB_PHASE[index] ?? 0;
      const x = width * (0.5 + 0.32 * Math.cos(time * speed + phase));
      const y = height * (0.5 + 0.28 * Math.sin(time * speed * 0.8 + phase * 1.3));
      const [r, g, b] = oklchToRgb(colour);
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      const rgb = `${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)}`;
      gradient.addColorStop(0, `rgb(${rgb} / 0.85)`);
      gradient.addColorStop(1, `rgb(${rgb} / 0)`);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
    });
  }
}
