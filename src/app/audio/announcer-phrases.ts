export const ANNOUNCER_PHRASES = {
  routePrefix: '[МАРШРУТ]',
  nextLabel: 'Следующая:',
  nextStopSpeechPrefix: 'Следующая остановка:',
  currentStopSpeechPrefix: 'Остановка:',
  doorsOpeningSpeech: 'Двери открываются.',
  doorsClosingSpeech: 'Осторожно, двери закрываются.',
  doorsOpenLedLabel: 'Двери открыты'
} as const;

export function formatApproachingSpeech(stopName: string): string {
  return `${ANNOUNCER_PHRASES.nextStopSpeechPrefix} ${stopName}.`;
}

export function formatArrivedSpeech(stopName: string): string {
  return `${ANNOUNCER_PHRASES.currentStopSpeechPrefix} ${stopName}. ${ANNOUNCER_PHRASES.doorsOpeningSpeech}`;
}

export function formatDepartingSpeech(nextStopName: string | null): string {
  if (!nextStopName) {
    return ANNOUNCER_PHRASES.doorsClosingSpeech;
  }
  return `${ANNOUNCER_PHRASES.doorsClosingSpeech} ${ANNOUNCER_PHRASES.nextStopSpeechPrefix} ${nextStopName}.`;
}
