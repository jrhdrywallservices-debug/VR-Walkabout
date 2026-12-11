// Offline 360° video export. Every output frame is rendered from a decoded
// source frame instead of being captured in real time, the source audio is
// mixed, and both are muxed into an H.264 MP4.

import {
  AudioBufferSink,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  Input,
  MATROSKA,
  MP4,
  Mp4OutputFormat,
  Output,
  QTFF,
  Quality,
  WEBM,
  canEncodeVideo,
  getFirstEncodableAudioCodec,
} from 'mediabunny';

const AUDIO_RATE = 48000;
const VIDEO_BITRATE = 8_000_000;
const AUDIO_BITRATE = 192_000;
const DEFAULT_FPS = 30;
const MAX_FPS = 60;

async function openSource({ video, file }) {
  const source = {
    video,
    name: file?.name || 'video',
    input: null,
    videoTrack: null,
    audioTrack: null,
    audioUnreadable: false,
    frames: null,
    fps: 0,
    firstTimestamp: 0,
    duration: Number.isFinite(video.duration) ? video.duration : 0,
  };
  if (!file) {
    source.audioUnreadable = true;
    return source;
  }
  source.input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM, MATROSKA] });
  if (!(await source.input.canRead())) {
    source.audioUnreadable = true;
    return source;
  }

  const videoTrack = await source.input.getPrimaryVideoTrack();
  if (videoTrack) {
    const { averagePacketRate } = await videoTrack.computePacketStats(120);
    if (Number.isFinite(averagePacketRate) && averagePacketRate > 0) source.fps = averagePacketRate;
    if (await videoTrack.canDecode()) {
      source.videoTrack = videoTrack;
      source.firstTimestamp = await videoTrack.getFirstTimestamp();
      source.duration = await videoTrack.computeDuration();
    }
  }

  const audioTrack = await source.input.getPrimaryAudioTrack();
  if (audioTrack) {
    if (await audioTrack.canDecode()) source.audioTrack = audioTrack;
    else source.audioUnreadable = true;
  }
  return source;
}

// Decodes a whole audio track into one buffer, placing each chunk by its timestamp.
async function decodeAudio(track, duration) {
  let pcm = null;
  for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers(undefined, duration)) {
    pcm ||= new AudioBuffer({
      length: Math.max(1, Math.ceil(duration * buffer.sampleRate)),
      numberOfChannels: buffer.numberOfChannels,
      sampleRate: buffer.sampleRate,
    });
    const offset = Math.round(timestamp * pcm.sampleRate);
    const skip = Math.max(0, -offset);
    const start = Math.max(0, offset);
    const count = Math.min(buffer.length - skip, pcm.length - start);
    if (count <= 0) continue;
    const channels = Math.min(pcm.numberOfChannels, buffer.numberOfChannels);
    for (let channel = 0; channel < channels; channel++) {
      pcm.copyToChannel(buffer.getChannelData(channel).subarray(skip, skip + count), channel, start);
    }
  }
  return pcm;
}

// Sums the source tracks into one stereo buffer at the output sample rate.
function mixAudio(buffers, duration) {
  const context = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * AUDIO_RATE)), AUDIO_RATE);
  for (const buffer of buffers) {
    const node = new AudioBufferSourceNode(context, { buffer });
    node.connect(context.destination);
    node.start();
  }
  return context.startRendering();
}

function audioSlice(buffer, start, end) {
  const slice = new AudioBuffer({
    length: end - start,
    numberOfChannels: buffer.numberOfChannels,
    sampleRate: buffer.sampleRate,
  });
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    slice.copyToChannel(buffer.getChannelData(channel).subarray(start, end), channel);
  }
  return slice;
}

// Fallback for sources the browser can play but WebCodecs cannot decode.
function seekVideo(video, time) {
  const target = Math.min(Math.max(0, time), Math.max(0, (video.duration || 0) - 0.001));
  if (Math.abs(video.currentTime - target) < 1e-4 && !video.seeking) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onSeeked = () => finish();
    const onError = () => finish(new Error('Could not read a frame from the source video'));
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    video.currentTime = target;
  });
}

// sources: [{ video: HTMLVideoElement, file: File }]
// drawFrame(frames): render the panorama onto `canvas`, drawing frames.get(video)
//   in place of each video element that has a decoded frame.
export async function renderPanoVideo({ canvas, sources: sourceList, drawFrame, onProgress }) {
  const videoQuality = new Quality({ bitrate: VIDEO_BITRATE });
  const audioQuality = new Quality({ bitrate: AUDIO_BITRATE });
  if (!(await canEncodeVideo('avc', { width: canvas.width, height: canvas.height, quality: videoQuality }))) {
    throw new Error('This browser cannot encode H.264 MP4 video');
  }

  const sources = [];
  let output = null;
  try {
    for (const item of sourceList) sources.push(await openSource(item));
    const duration = Math.max(...sources.map((source) => source.duration));
    if (!(duration > 0)) throw new Error('Could not determine the video duration');
    const fps = Math.min(MAX_FPS, Math.max(...sources.map((source) => source.fps)) || DEFAULT_FPS);
    const frameCount = Math.max(1, Math.round(duration * fps));
    const frameDuration = 1 / fps;

    const warnings = [];
    const audioTracks = [];
    for (const source of sources) {
      if (source.audioUnreadable) warnings.push(`audio from “${source.name}” could not be read`);
      if (!source.audioTrack) continue;
      const pcm = await decodeAudio(source.audioTrack, duration);
      if (pcm) audioTracks.push(pcm);
    }
    const audio = audioTracks.length ? await mixAudio(audioTracks, duration) : null;
    const audioCodec = audio
      ? await getFirstEncodableAudioCodec(['aac', 'opus'], {
        numberOfChannels: 2,
        sampleRate: AUDIO_RATE,
        quality: audioQuality,
      })
      : null;
    if (audio && !audioCodec) throw new Error('This browser cannot encode audio for MP4 export');

    output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target: new BufferTarget(),
    });
    const videoSource = new CanvasSource(canvas, { codec: 'avc', quality: videoQuality });
    output.addVideoTrack(videoSource);
    let audioSource = null;
    if (audio) {
      audioSource = new AudioBufferSource({ codec: audioCodec, quality: audioQuality });
      output.addAudioTrack(audioSource);
    }
    await output.start();

    for (const source of sources) {
      if (!source.videoTrack) continue;
      const sink = new CanvasSink(source.videoTrack, {
        width: source.video.videoWidth,
        height: source.video.videoHeight,
        fit: 'fill',
        poolSize: 1,
      });
      // Sample mid-frame so rounding never selects the previous source frame.
      const times = Array.from({ length: frameCount }, (_, index) =>
        Math.max(source.firstTimestamp, (index + 0.5) * frameDuration)
      );
      source.frames = sink.canvasesAtTimestamps(times);
    }

    let audioCursor = 0;
    for (let index = 0; index < frameCount; index++) {
      const time = index * frameDuration;
      const frames = new Map();
      for (const source of sources) {
        if (source.frames) {
          const { value } = await source.frames.next();
          if (value) frames.set(source.video, value.canvas);
        } else {
          await seekVideo(source.video, time + frameDuration / 2);
        }
      }
      drawFrame(frames);
      await videoSource.add(time, frameDuration);

      // Feed audio alongside the video so the two tracks stay interleaved in the file.
      if (audioSource) {
        const last = index === frameCount - 1;
        const end = last
          ? audio.length
          : Math.min(audio.length, Math.round((time + frameDuration) * AUDIO_RATE));
        if (end > audioCursor && (last || end - audioCursor >= AUDIO_RATE / 2)) {
          await audioSource.add(audioSlice(audio, audioCursor, end));
          audioCursor = end;
        }
      }
      onProgress?.((index + 1) / frameCount);
    }

    await output.finalize();
    return {
      blob: new Blob([output.target.buffer], { type: 'video/mp4' }),
      warnings,
      fps,
      frameCount,
      audioCodec,
    };
  } catch (error) {
    if (output?.state === 'started') await output.cancel().catch(() => {});
    throw error;
  } finally {
    for (const source of sources) {
      await source.frames?.return();
      source.input?.dispose();
    }
  }
}
