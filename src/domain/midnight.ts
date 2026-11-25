const MIDNIGHT_SEARCH_MS = 48 * 60 * 60 * 1000;
const MIDNIGHT_SEARCH_STEPS = 28;

type Bounds = { before: number; after: number };

function localDateIn(zone: string): (ms: number) => string {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return (ms) => format.format(new Date(ms));
}

export function nextLocalMidnight(zone: string, now: string): string {
  const dateAt = localDateIn(zone);
  const nowMs = Date.parse(now);
  const today = dateAt(nowMs);
  const start: Bounds = { before: nowMs, after: nowMs + MIDNIGHT_SEARCH_MS };
  const { after } = Array.from({ length: MIDNIGHT_SEARCH_STEPS }).reduce<Bounds>((bounds) => {
    const middle = Math.floor((bounds.before + bounds.after) / 2);
    return dateAt(middle) === today ? { before: middle, after: bounds.after } : { before: bounds.before, after: middle };
  }, start);
  return new Date(after).toISOString();
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

type WallClock = (ms: number) => number;

function wallClockIn(zone: string): WallClock {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  return (ms) => {
    const field = Object.fromEntries(format.formatToParts(new Date(ms)).map((part) => [part.type, Number(part.value)]));
    return Date.UTC(field.year, field.month - 1, field.day, field.hour, field.minute, field.second);
  };
}

function instantAt(wallMs: number, wallAt: WallClock): number {
  const guess = wallMs - (wallAt(wallMs) - wallMs);
  return wallMs - (wallAt(guess) - guess);
}

export function nextLocalTime(zone: string, now: string, hour: number, minute: number): string {
  const wallAt = wallClockIn(zone);
  const nowMs = Date.parse(now);
  const today = new Date(wallAt(nowMs));
  const wallMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), hour, minute);
  const sameDay = instantAt(wallMs, wallAt);
  return new Date(sameDay > nowMs ? sameDay : instantAt(wallMs + MS_PER_DAY, wallAt)).toISOString();
}

type WallTime = { year: number; month: number; day: number; hour: number; minute: number };

export function localInstant(zone: string, { year, month, day, hour, minute }: WallTime): string {
  return new Date(instantAt(Date.UTC(year, month, day, hour, minute), wallClockIn(zone))).toISOString();
}
