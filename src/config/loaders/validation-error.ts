export class ConfigValidationError extends Error {
  public readonly configKind: string;
  public readonly issues: readonly string[];

  public constructor(configKind: string, issues: readonly string[]) {
    super(`Ошибка валидации конфига [${configKind}]:\n- ${issues.join('\n- ')}`);
    this.name = 'ConfigValidationError';
    this.configKind = configKind;
    this.issues = issues;
  }
}

export function assertFinitePositive(
  value: unknown,
  label: string,
  issues: string[]
): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    issues.push(`${label} должно быть конечным числом > 0 (получено: ${String(value)})`);
    return false;
  }
  return true;
}

export function assertFiniteNumber(
  value: unknown,
  label: string,
  issues: string[]
): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push(`${label} должно быть конечным числом (получено: ${String(value)})`);
    return false;
  }
  return true;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
