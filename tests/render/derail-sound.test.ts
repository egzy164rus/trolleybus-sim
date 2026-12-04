import { type DerailAudioContextLike, DerailSoundPlayer } from '@render/index';
import { describe, expect, it, vi } from 'vitest';

function createMockAudioContext(): {
  ctx: DerailAudioContextLike;
  oscStart: ReturnType<typeof vi.fn>;
  noiseStart: ReturnType<typeof vi.fn>;
} {
  const oscStart = vi.fn();
  const noiseStart = vi.fn();
  const mockParam = {
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn()
  };

  const ctx: DerailAudioContextLike = {
    currentTime: 0,
    sampleRate: 44100,
    state: 'running',
    destination: {} as AudioNode,
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createBuffer: vi.fn((_ch: number, len: number) => ({
      getChannelData: () => new Float32Array(len)
    })) as unknown as DerailAudioContextLike['createBuffer'],
    createBufferSource: vi.fn(() => ({
      buffer: null,
      connect: vi.fn(),
      start: noiseStart
    })) as unknown as DerailAudioContextLike['createBufferSource'],
    createBiquadFilter: vi.fn(() => ({
      type: 'bandpass',
      frequency: mockParam,
      Q: mockParam,
      connect: vi.fn()
    })) as unknown as DerailAudioContextLike['createBiquadFilter'],
    createGain: vi.fn(() => ({
      gain: mockParam,
      connect: vi.fn()
    })) as unknown as DerailAudioContextLike['createGain'],
    createOscillator: vi.fn(() => ({
      type: 'triangle',
      frequency: mockParam,
      connect: vi.fn(),
      start: oscStart,
      stop: vi.fn()
    })) as unknown as DerailAudioContextLike['createOscillator']
  };

  return { ctx, oscStart, noiseStart };
}

describe('render/audio/DerailSoundPlayer (15.4.2.3)', () => {
  it('sound plays once per derail event', () => {
    const { ctx, oscStart, noiseStart } = createMockAudioContext();
    const createAudioContext = vi.fn(() => ctx);
    const player = new DerailSoundPlayer({
      sound: { enabled: true },
      createAudioContext
    });
    try {
      const played = player.play();
      expect(played).toBe(true);
      expect(createAudioContext).toHaveBeenCalledTimes(1);
      expect(oscStart).toHaveBeenCalledTimes(1);
      expect(noiseStart).toHaveBeenCalledTimes(1);
    } finally {
      player.dispose();
    }
  });

  it('sound disabled when settings.sound.enabled === false', () => {
    const { ctx, oscStart, noiseStart } = createMockAudioContext();
    const createAudioContext = vi.fn(() => ctx);
    const player = new DerailSoundPlayer({
      sound: { enabled: false },
      createAudioContext
    });
    try {
      const played = player.play();
      expect(played).toBe(false);
      expect(createAudioContext).not.toHaveBeenCalled();
      expect(oscStart).not.toHaveBeenCalled();
      expect(noiseStart).not.toHaveBeenCalled();
    } finally {
      player.dispose();
    }
  });
});
