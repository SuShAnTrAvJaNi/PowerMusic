export type AudioFormat = 'mp3' | 'flac' | 'mp4' | 'wav' | 'ogg' | 'unknown';

export type DurationSource = 'xing' | 'streaminfo' | 'bitrate-estimate' | 'tag';

// Random-access reader over a file, so parsers never load whole files into memory.
export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface ParsedTags {
  title?: string;
  artist?: string;
  albumArtist?: string;
  album?: string;
  trackNumber?: number;
  discNumber?: number;
  year?: string;
  genre?: string;
}

export interface ReplayGainInfo {
  trackGainDb?: number;
  trackPeak?: number;
  albumGainDb?: number;
  albumPeak?: number;
}

export interface AudioInfo {
  format: AudioFormat;
  sampleRate: number | null;
  channels: number | null;
  bitDepth: number | null;
  durationSec: number | null;
  durationSource: DurationSource | null;
}

export interface ArtworkData {
  mime: string;
  bytes: ArrayBuffer;
}

export interface ParsedMetadata {
  tags: ParsedTags;
  audio: AudioInfo;
  replayGain: ReplayGainInfo;
  artwork: ArtworkData | null;
}

// The persisted library row. Audio and artwork Blobs live in their own object stores.
export interface TrackRecord {
  id: string;
  fingerprint: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  lastModified: number;
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  trackNumber: number | null;
  discNumber: number | null;
  year: string;
  genre: string;
  format: AudioFormat;
  sampleRate: number | null;
  channels: number | null;
  bitDepth: number | null;
  durationSec: number | null;
  durationSource: DurationSource | null;
  replayGain: ReplayGainInfo;
  hasArtwork: boolean;
  addedAt: number;
}
