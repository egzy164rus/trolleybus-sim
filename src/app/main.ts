import { startApplication } from './bootstrap';

const canvas = document.getElementById('viewport');
if (!(canvas instanceof HTMLCanvasElement)) {
  throw new Error('Не найден элемент canvas#viewport');
}

let cleanup: (() => void) | null = null;

startApplication(canvas)
  .then((dispose) => {
    cleanup = dispose;
  })
  .catch((err) => {
    console.error('Ошибка запуска симулятора:', err);
  });

window.addEventListener('beforeunload', () => {
  cleanup?.();
});
