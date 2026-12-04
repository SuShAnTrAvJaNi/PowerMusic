// Minimal typings for the parts of Butterchurn that PowerMusic uses. The packages ship no types.
declare module 'butterchurn' {
  export interface ButterchurnOptions {
    width: number;
    height: number;
    meshWidth?: number;
    meshHeight?: number;
    pixelRatio?: number;
    textureRatio?: number;
  }

  export interface ButterchurnVisualizer {
    connectAudio(node: AudioNode): void;
    loadPreset(preset: unknown, blendSeconds: number): void;
    render(options?: { elapsedTime?: number }): void;
    setRendererSize(width: number, height: number, options?: object): void;
  }

  const butterchurn: {
    createVisualizer(context: AudioContext, canvas: HTMLCanvasElement, options: ButterchurnOptions): ButterchurnVisualizer;
  };
  export default butterchurn;
}

declare module 'butterchurn-presets' {
  const presets: { getPresets(): Record<string, unknown> };
  export default presets;
}
