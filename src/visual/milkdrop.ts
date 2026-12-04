// Butterchurn (Milkdrop-compatible WebGL) wrapper. Butterchurn and its ~12 MB preset pack are loaded
// with dynamic import, so they cost nothing until the Milkdrop mode is first opened. Presets are
// Butterchurn's native JSON format. Raw .milk text parsing is out of scope for v1.
import type { ButterchurnVisualizer } from 'butterchurn';

export interface MilkdropHandle {
  readonly presetNames: readonly string[];
  connect(node: AudioNode): void;
  loadPreset(index: number, blendSeconds?: number): void;
  render(): void;
  setSize(width: number, height: number): void;
  dispose(): void;
}

// Returns true when a WebGL2 context can be created. Milkdrop needs it. Callers check this before
// loading the chunk, so unsupported browsers get a message rather than a broken canvas.
export function webgl2Available(canvas: HTMLCanvasElement): boolean {
  try {
    return canvas.getContext('webgl2') !== null;
  } catch {
    return false;
  }
}

export async function createMilkdrop(context: AudioContext, canvas: HTMLCanvasElement): Promise<MilkdropHandle> {
  if (!webgl2Available(canvas)) throw new Error('WebGL2 is not available, so Milkdrop visuals cannot run.');
  const [butterchurnModule, presetsModule] = await Promise.all([import('butterchurn'), import('butterchurn-presets')]);
  const butterchurn = butterchurnModule.default;
  const presets = presetsModule.default.getPresets();
  const names = Object.keys(presets);
  if (names.length === 0) throw new Error('No Milkdrop presets are available.');

  const width = Math.max(1, canvas.width);
  const height = Math.max(1, canvas.height);
  const visualizer: ButterchurnVisualizer = butterchurn.createVisualizer(context, canvas, {
    width,
    height,
    pixelRatio: 1,
    textureRatio: 1,
  });
  visualizer.loadPreset(presets[names[0] ?? ''], 0);

  return {
    presetNames: names,
    connect(node: AudioNode): void {
      visualizer.connectAudio(node);
    },
    loadPreset(index: number, blendSeconds = 1): void {
      const name = names[((index % names.length) + names.length) % names.length] ?? names[0] ?? '';
      visualizer.loadPreset(presets[name], blendSeconds);
    },
    render(): void {
      visualizer.render();
    },
    setSize(nextWidth: number, nextHeight: number): void {
      visualizer.setRendererSize(Math.max(1, nextWidth), Math.max(1, nextHeight));
    },
    dispose(): void {
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}
