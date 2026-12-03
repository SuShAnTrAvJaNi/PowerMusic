// Decodes a track blob into an AudioBuffer and copies channel data for transfer to workers.

export async function decodeTrack(context: BaseAudioContext, blob: Blob): Promise<AudioBuffer> {
  const data = await blob.arrayBuffer();
  return context.decodeAudioData(data);
}

// Copies every channel so the buffer's own storage is never detached or transferred.
export function copyChannels(buffer: AudioBuffer): Float32Array[] {
  const channels: Float32Array[] = [];
  for (let index = 0; index < buffer.numberOfChannels; index++) {
    channels.push(Float32Array.from(buffer.getChannelData(index)));
  }
  return channels;
}

export function audioBufferFromChannels(channels: readonly Float32Array[], sampleRate: number): AudioBuffer {
  const length = channels[0]?.length ?? 0;
  const buffer = new AudioBuffer({ length, numberOfChannels: Math.max(1, channels.length), sampleRate });
  channels.forEach((channel, index) => buffer.copyToChannel(channel as Float32Array<ArrayBuffer>, index));
  return buffer;
}
