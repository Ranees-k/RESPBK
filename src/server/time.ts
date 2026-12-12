const WEEKDAY_INDEX: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

export function zonedParts(instant: Date, timeZone: string) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
  });
  const parts = Object.fromEntries(format.formatToParts(instant).map((part) => [part.type, part.value]));
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return {
    year: parts.year ?? "1970",
    month: parts.month ?? "01",
    day: parts.day ?? "01",
    hour: hour ?? "00",
    minute: parts.minute ?? "00",
    second: parts.second ?? "00",
    weekday: (parts.weekday ?? "Sun").slice(0, 3).toLowerCase(),
  };
}

export function formatDate(instant: Date, timeZone: string) {
  const parts = zonedParts(instant, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function formatTime(instant: Date, timeZone: string) {
  const parts = zonedParts(instant, timeZone);
  return `${parts.hour}:${parts.minute}`;
}

export function addDays(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

export function weekdayIndex(date: string, timeZone: string) {
  return WEEKDAY_INDEX[zonedParts(zonedToUtc(date, "12:00", timeZone), timeZone).weekday] ?? 0;
}

export function zoneOffsetMs(instant: Date, timeZone: string) {
  const parts = zonedParts(instant, timeZone);
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - instant.getTime();
}

export function zonedToUtc(date: string, time: string, timeZone: string) {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offset = zoneOffsetMs(new Date(utcGuess), timeZone);
  let instant = utcGuess - offset;
  const corrected = zoneOffsetMs(new Date(instant), timeZone);
  if (corrected !== offset) instant = utcGuess - corrected;
  return new Date(instant);
}

export function todayInZone(timeZone: string, now = new Date()) {
  return formatDate(now, timeZone);
}

export function nextWeekday(fromDate: string, target: number, timeZone: string) {
  for (let offset = 1; offset <= 7; offset += 1) {
    const candidate = addDays(fromDate, offset);
    if (weekdayIndex(candidate, timeZone) === target) return candidate;
  }
  return addDays(fromDate, 7);
}

export function minutesOf(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

export function timeOf(minutes: number) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

const WEEKDAY_WORDS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

export function parseSchedule(text: string, timeZone: string, now = new Date()) {
  const lower = text.toLowerCase();
  const today = todayInZone(timeZone, now);
  let date: string | undefined;
  if (/\btoday\b/.test(lower)) date = today;
  else if (/\btomorrow\b/.test(lower)) date = addDays(today, 1);
  else {
    for (const [word, index] of Object.entries(WEEKDAY_WORDS)) {
      if (lower.includes(word)) {
        date = nextWeekday(today, index, timeZone);
        break;
      }
    }
  }

  const match = lower.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?\b/);
  let time: string | undefined;
  if (match && (match[3] || match[2] || Number(match[1]) <= 12)) {
    let hour = Number(match[1]);
    const minute = Number(match[2] ?? "0");
    const meridiem = match[3]?.replace(/\./g, "");
    if (meridiem?.startsWith("p") && hour < 12) hour += 12;
    if (meridiem?.startsWith("a") && hour === 12) hour = 0;
    if (!meridiem && !match[2]) {
      if (hour >= 1 && hour <= 7) hour += 12;
      if (hour === 12) hour = 12;
    }
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }
  }
  return { date, time };
}

export function parseName(text: string) {
  const explicit = text.match(/\b(?:my name is|i am|i'm|this is)\s+([A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*){0,2})/i);
  if (!explicit) return undefined;
  return explicit[1]
    .replace(/[.,!?]+$/g, "")
    .split(/\s+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}
