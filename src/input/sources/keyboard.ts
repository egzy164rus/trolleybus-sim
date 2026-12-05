import type { DoorCommand } from '@shared/index';
import type { RawPlayerInput } from '../types';

/**
 * Минимальный источник клавиатурного ввода (без жёсткой привязки к window).
 * Конвенция:
 * - KeyA / ArrowLeft  => raw.steer = -1 (влево)
 * - KeyD / ArrowRight => raw.steer = +1 (вправо)
 * - KeyW / ArrowUp    => throttle = 1 (тяга)
 * - KeyS / ArrowDown  => brake = 1 (рабочий тормоз)
 */
export class KeyboardInputSource {
  private readonly pressed = new Set<string>();
  private reverseGear = false;
  private handbrake = false;
  private pendingDoorCommand: DoorCommand = 'none';
  private pendingReattach = false;
  private pendingLower = false;

  public onKeyDown(code: string, repeat = false): void {
    this.pressed.add(code);
    if (repeat) return;

    if (code === 'KeyR') {
      this.reverseGear = !this.reverseGear;
    } else if (code === 'Space') {
      this.handbrake = !this.handbrake;
    } else if (code === 'KeyE') {
      this.pendingDoorCommand = 'toggle';
    } else if (code === 'KeyP') {
      this.pendingReattach = true;
    } else if (code === 'KeyO') {
      this.pendingLower = true;
    }
  }

  public onKeyUp(code: string): void {
    this.pressed.delete(code);
  }

  public setHandbrake(active: boolean): void {
    this.handbrake = active;
  }

  public getHandbrake(): boolean {
    return this.handbrake;
  }

  public reset(): void {
    this.pressed.clear();
    this.pendingDoorCommand = 'none';
    this.pendingReattach = false;
    this.pendingLower = false;
  }

  public sample(): RawPlayerInput {
    const left = this.pressed.has('KeyA') || this.pressed.has('ArrowLeft');
    const right = this.pressed.has('KeyD') || this.pressed.has('ArrowRight');
    const steer = (right ? 1 : 0) - (left ? 1 : 0);

    const throttle = this.pressed.has('KeyW') || this.pressed.has('ArrowUp') ? 1 : 0;
    const brake = this.pressed.has('KeyS') || this.pressed.has('ArrowDown') ? 1 : 0;

    const doorCommand = this.pendingDoorCommand;
    const reattachPoles = this.pendingReattach;
    const lowerPoles = this.pendingLower;

    // Одноразовые триггеры сбрасываются после чтения за тик/кадр.
    this.pendingDoorCommand = 'none';
    this.pendingReattach = false;
    this.pendingLower = false;

    return {
      steer,
      throttle,
      brake,
      reverseGear: this.reverseGear,
      handbrake: this.handbrake,
      doorCommand,
      reattachPoles,
      lowerPoles
    };
  }
}
