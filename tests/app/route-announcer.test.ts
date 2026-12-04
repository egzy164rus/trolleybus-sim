import { describe, expect, it, vi } from 'vitest';
import {
  ANNOUNCER_PHRASES,
  formatApproachingSpeech,
  formatArrivedSpeech
} from '../../src/app/audio/announcer-phrases';
import {
  RouteAnnouncerSound,
  type SpeechSynthesisLike,
  type SpeechSynthesisUtteranceLike
} from '../../src/app/audio/route-announcer-sound';
import { formatRouteLedText } from '../../src/app/hud/route-hud';
import {
  type AnnouncerStop,
  forwardXZFromQuat,
  RouteAnnouncer
} from '../../src/app/route-announcer';

const TEST_STOPS: readonly AnnouncerStop[] = [
  { id: 'stop_1', name: 'Пл. Восстания', x: 2.6, z: -75 },
  { id: 'stop_2', name: 'Парк Победы', x: 2.6, z: -195 }
];

describe('app/route-announcer & LED HUD & Web Speech (15.B.3)', () => {
  it('triggers approaching exactly once when crossing the 50 m threshold', () => {
    const announcer = new RouteAnnouncer();
    const forwardXZ = { x: 0, z: -1 };

    // До порога 50 м — тишина
    const far = announcer.step({
      position: { x: 0, z: -10 },
      forwardXZ,
      speedMps: 8,
      stops: TEST_STOPS
    });
    expect(far.event).toBeNull();
    expect(far.nextStop?.id).toBe('stop_1');

    // Пересекли порог <= 50 м -> одно событие approaching
    const enter50 = announcer.step({
      position: { x: 0, z: -30 },
      forwardXZ,
      speedMps: 8,
      stops: TEST_STOPS
    });
    expect(enter50.event).toEqual({
      type: 'approaching',
      stop: TEST_STOPS[0],
      distanceM: expect.any(Number),
      phrase: formatApproachingSpeech('Пл. Восстания')
    });
    expect(enter50.event!.distanceM).toBeLessThanOrEqual(50);

    // Дальнейшее приближение (40 м, 15 м) не должно спамить повторными событиями
    const closer40 = announcer.step({
      position: { x: 0, z: -35 },
      forwardXZ,
      speedMps: 6,
      stops: TEST_STOPS
    });
    const closer15 = announcer.step({
      position: { x: 0, z: -60 },
      forwardXZ,
      speedMps: 4,
      stops: TEST_STOPS
    });
    expect(closer40.event).toBeNull();
    expect(closer15.event).toBeNull();
  });

  it('triggers arrived exactly once at <= 5 m with speed < 1 km/h and updates LED display text', () => {
    const announcer = new RouteAnnouncer();
    const forwardXZ = { x: 0, z: -1 };

    // На высокой скорости (10 км/ч) даже в <= 5 м прибытие ещё не объявляется
    const fastPass = announcer.step({
      position: { x: 2.0, z: -72 },
      forwardXZ,
      speedMps: 10 / 3.6,
      stops: TEST_STOPS
    });
    expect(fastPass.event?.type).toBe('approaching');
    expect(fastPass.arrivedStop).toBeNull();
    expect(formatRouteLedText(fastPass, false)).toBe(
      `${ANNOUNCER_PHRASES.routePrefix} ${ANNOUNCER_PHRASES.nextLabel} Пл. Восстания`
    );

    // Остановились у остановки (<= 5 м, скорость < 1 км/ч) -> ровно одно событие arrived
    const arrived = announcer.step({
      position: { x: 2.0, z: -74 },
      forwardXZ,
      speedMps: 0.1,
      stops: TEST_STOPS
    });
    expect(arrived.event).toEqual({
      type: 'arrived',
      stop: TEST_STOPS[0],
      distanceM: expect.any(Number),
      phrase: formatArrivedSpeech('Пл. Восстания')
    });
    expect(arrived.arrivedStop?.id).toBe('stop_1');
    expect(formatRouteLedText(arrived, true)).toBe(
      `Пл. Восстания | ${ANNOUNCER_PHRASES.doorsOpenLedLabel}`
    );

    // Повторные тики на остановке не должны повторять arrived
    const stillStopped = announcer.step({
      position: { x: 2.0, z: -74 },
      forwardXZ,
      speedMps: 0,
      stops: TEST_STOPS
    });
    expect(stillStopped.event).toBeNull();

    // После reset() та же остановка может объявляться снова
    announcer.reset();
    const afterReset = announcer.step({
      position: { x: 2.0, z: -74 },
      forwardXZ,
      speedMps: 0,
      stops: TEST_STOPS
    });
    expect(afterReset.event?.type).toBe('arrived');
  });

  it('ignores stops behind the trolleybus and respects travel direction', () => {
    const announcer = new RouteAnnouncer();

    // Стоим в z = -90 (остановка stop_1 в z = -75 уже позади при движении на север -Z)
    const movingNorth = announcer.step({
      position: { x: 0, z: -90 },
      forwardXZ: { x: 0, z: -1 },
      speedMps: 8,
      stops: TEST_STOPS
    });
    expect(movingNorth.nextStop?.id).toBe('stop_2');
    expect(movingNorth.event).toBeNull();

    // Если развернулись на юг (+Z) от z = -110 (в 35 м от stop_1 = -75), stop_1 теперь впереди!
    const movingSouth = announcer.step({
      position: { x: 0, z: -110 },
      forwardXZ: { x: 0, z: 1 },
      speedMps: 8,
      stops: TEST_STOPS
    });
    expect(movingSouth.nextStop?.id).toBe('stop_1');
    expect(movingSouth.event?.type).toBe('approaching');

    // Проверка соглашения -Z из кватерниона идентичности
    const fwdIdentity = forwardXZFromQuat({ x: 0, y: 0, z: 0, w: 1 });
    expect(fwdIdentity.x).toBeCloseTo(0, 5);
    expect(fwdIdentity.z).toBeCloseTo(-1, 5);
  });

  it('speaks ru-RU phrase via mocked speechSynthesis after ding-dong without hanging in Node.js', () => {
    const spoken: SpeechSynthesisUtteranceLike[] = [];
    const mockSynth: SpeechSynthesisLike = {
      speak: vi.fn((u) => {
        spoken.push(u);
      }),
      cancel: vi.fn()
    };

    const sound = new RouteAnnouncerSound({
      enabled: true,
      speechSynthesis: mockSynth,
      createUtterance: (text) => ({ text, lang: '' }),
      chimeDelayMs: 0
    });

    const dingSpy = vi.spyOn(sound, 'playDingDong');
    const phrase = formatApproachingSpeech('Пл. Революции');
    sound.announce(phrase);

    expect(dingSpy).toHaveBeenCalledTimes(1);
    expect(mockSynth.cancel).toHaveBeenCalledTimes(1);
    expect(mockSynth.speak).toHaveBeenCalledTimes(1);
    expect(spoken[0]).toEqual({ text: phrase, lang: 'ru-RU' });

    sound.dispose();
  });
});
