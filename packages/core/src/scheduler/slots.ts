export interface LocalDateTimeParts {
  dateStr: string;
  timeStr: string;
}

export interface ComputeSequentialSlotsOptions {
  count: number;
  dailyTimes: string[];
  timeZone: string;
  startAfter?: Date;
  occupiedSlotKeys?: Set<string>;
}

export interface ScheduledSlot {
  slotKey: string;
  scheduledAt: Date;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function getLocalNumericParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError("Invalid Date provided");
  }

  const parts = getFormatter(timeZone).formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "hour":
        hour = Number(part.value);
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "second":
        second = Number(part.value);
        break;
      default:
        break;
    }
  }

  if (hour === 24) {
    hour = 0;
  }

  return { year, month, day, hour, minute, second };
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function pad4(value: number): string {
  return String(value).padStart(4, "0");
}

function parseDateStr(dateStr: string): { year: number; month: number; day: number } {
  const match = DATE_RE.exec(dateStr);
  if (!match) {
    throw new RangeError(`Invalid date string "${dateStr}"; expected YYYY-MM-DD`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));

  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new RangeError(`Invalid calendar date "${dateStr}"`);
  }

  return { year, month, day };
}

function parseTimeStr(timeStr: string): { hour: number; minute: number } {
  const match = TIME_RE.exec(timeStr);
  if (!match) {
    throw new RangeError(`Invalid time string "${timeStr}"; expected HH:mm`);
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new RangeError(`Time out of range "${timeStr}"; expected 00:00..23:59`);
  }

  return { hour, minute };
}

function addDaysToDateStr(dateStr: string, days: number): string {
  const { year, month, day } = parseDateStr(dateStr);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return `${pad4(shifted.getUTCFullYear())}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

function getTzOffsetMs(utcMs: number, timeZone: string): number {
  const flooredUtcMs = Math.floor(utcMs / 1000) * 1000;
  const parts = getLocalNumericParts(new Date(flooredUtcMs), timeZone);
  const localAsUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    0
  );
  return localAsUtcMs - flooredUtcMs;
}

export function formatLocalDateTimeInTz(date: Date, timeZone: string): LocalDateTimeParts {
  const parts = getLocalNumericParts(date, timeZone);
  return {
    dateStr: `${pad4(parts.year)}-${pad2(parts.month)}-${pad2(parts.day)}`,
    timeStr: `${pad2(parts.hour)}:${pad2(parts.minute)}`,
  };
}

export function zonedDateTimeToUtc(dateStr: string, timeStr: string, timeZone: string): Date {
  const { year, month, day } = parseDateStr(dateStr);
  const { hour, minute } = parseTimeStr(timeStr);
  getFormatter(timeZone);

  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guessUtcMs = targetAsUtcMs;
  const seen = new Set<number>();

  for (let i = 0; i < 4; i++) {
    seen.add(guessUtcMs);
    const offsetMs = getTzOffsetMs(guessUtcMs, timeZone);
    const nextGuessUtcMs = targetAsUtcMs - offsetMs;

    if (nextGuessUtcMs === guessUtcMs) {
      return new Date(guessUtcMs);
    }

    if (seen.has(nextGuessUtcMs)) {
      // Non-existent DST spring-forward wall time: advance into the post-transition offset.
      return new Date(Math.max(guessUtcMs, nextGuessUtcMs));
    }

    guessUtcMs = nextGuessUtcMs;
  }

  return new Date(guessUtcMs);
}

export function computeSequentialSlots(opts: ComputeSequentialSlotsOptions): ScheduledSlot[] {
  const { count, dailyTimes, timeZone, startAfter = new Date(), occupiedSlotKeys } = opts;

  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`count must be a non-negative integer, received ${count}`);
  }

  const { dateStr: startDateStr } = formatLocalDateTimeInTz(startAfter, timeZone);

  const uniqueTimes = new Set<string>();
  for (const timeStr of dailyTimes) {
    parseTimeStr(timeStr);
    uniqueTimes.add(timeStr);
  }

  if (count === 0) {
    return [];
  }

  if (uniqueTimes.size === 0) {
    throw new RangeError("dailyTimes must contain at least one valid HH:mm time when count > 0");
  }

  const sortedTimes = Array.from(uniqueTimes).sort();
  const startAfterMs = startAfter.getTime();
  const results: ScheduledSlot[] = [];

  for (let dayOffset = 0; results.length < count; dayOffset++) {
    const dateStr = addDaysToDateStr(startDateStr, dayOffset);
    for (const timeStr of sortedTimes) {
      const slotKey = `${dateStr} ${timeStr}`;
      if (occupiedSlotKeys?.has(slotKey)) {
        continue;
      }

      const scheduledAt = zonedDateTimeToUtc(dateStr, timeStr, timeZone);
      if (scheduledAt.getTime() <= startAfterMs) {
        continue;
      }

      results.push({ slotKey, scheduledAt });
      if (results.length === count) {
        break;
      }
    }
  }

  return results;
}
