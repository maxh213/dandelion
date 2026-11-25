import { nextLocalTime } from '../render/index.ts';

type ChildExit = { status: number | 'missing' | 'timeout'; stdout: string; stderr: string };

type Moment = { now: string; zone: string };

type Output = Pick<ChildExit, 'stdout' | 'stderr'>;

type LimitReader = (output: Output) => string | undefined;

type ResetClock = { hour: number; minute: number; zone: string };

type Fields = Record<string, unknown>;

const LIMIT_HIT = /^You['’]ve hit your (?:[^\s·]+ )*limits?\b/;
const RESET_CLOCK = /\bresets (1[0-2]|0?[1-9])(?::([0-5]\d))? ?(am|pm)\b(?: \(([^)]+)\))?/i;
const FALLBACK_MS = 60 * 60 * 1000;
const NOON = 12;

function finalLine(text: string): string {
  const trimmed = text.trimEnd();
  return trimmed.slice(trimmed.lastIndexOf('\n') + 1);
}

function parsed(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function isFields(value: unknown): value is Fields {
  return Object.prototype.toString.call(value) === '[object Object]';
}

function isLimitText(value: unknown): value is string {
  return typeof value === 'string' && LIMIT_HIT.test(value);
}

const RESULT_CHECKS: ((result: Fields) => boolean)[] = [(result) => result['type'] === 'result', (result) => result['is_error'] === true, (result) => isLimitText(result['result'])];

function claudeLimitIn(line: string): string | undefined {
  const value = parsed(line);
  return isFields(value) && RESULT_CHECKS.every((check) => check(value)) ? String(value['result']) : undefined;
}

function claudeLimit({ stdout, stderr }: Output): string | undefined {
  return claudeLimitIn(finalLine(stdout)) ?? claudeLimitIn(finalLine(stderr));
}

const GROK_LIMIT = /^(?:Error: )?You['’]ve reached your (?:[^\s.]+ )*usage limit\b/;

function grokErrorMessage(line: string): string | undefined {
  const value = parsed(line);
  return isFields(value) && value['type'] === 'error' && typeof value['message'] === 'string' ? value['message'] : undefined;
}

function grokLimitIn(text: string): string | undefined {
  const line = finalLine(text).trim();
  return [line, grokErrorMessage(line)].find((said) => said !== undefined && GROK_LIMIT.test(said));
}

function grokLimit({ stdout, stderr }: Output): string | undefined {
  return grokLimitIn(stderr) ?? grokLimitIn(stdout);
}

const LIMIT_READERS: Partial<Record<string, LimitReader>> = { claude: claudeLimit, 'claude-work': claudeLimit, 'claude-animus': claudeLimit, grok: grokLimit };

function hourLater(now: string): string {
  return new Date(Date.parse(now) + FALLBACK_MS).toISOString();
}

function clockOf(match: RegExpExecArray, zone: string): ResetClock {
  const afternoon = match[3].toLowerCase() === 'pm' ? NOON : 0;
  return { hour: (Number(match[1]) % NOON) + afternoon, minute: Number(match[2] ?? 0), zone: match[4] ?? zone };
}

function nextReset({ hour, minute, zone }: ResetClock, now: string): string {
  try {
    return nextLocalTime(zone, now, hour, minute);
  } catch {
    return hourLater(now);
  }
}

function untilOf(text: string, at: Moment): string {
  const match = RESET_CLOCK.exec(text);
  return match === null ? hourLater(at.now) : nextReset(clockOf(match, at.zone), at.now);
}

function failed(status: ChildExit['status']): boolean {
  return typeof status === 'number' && status !== 0;
}

function readUntil(account: string, output: Output, at: Moment): string | undefined {
  const text = LIMIT_READERS[account]?.(output);
  return text === undefined ? undefined : untilOf(text, at);
}

export function blockedUntil(account: string, exit: ChildExit, at: Moment): string | undefined {
  return failed(exit.status) ? readUntil(account, exit, at) : undefined;
}

export function reportedUntil(account: string, output: string, at: Moment): string {
  return readUntil(account, { stdout: output, stderr: '' }, at) ?? hourLater(at.now);
}
