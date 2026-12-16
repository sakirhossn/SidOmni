import { redactSensitiveData } from '@sidomni/shared';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export function logStructured(
  level: LogLevel,
  message: string,
  context: Record<string, unknown> = {},
): void {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    service: 'sidomni-worker',
    message,
    ...redactSensitiveData(context),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}
