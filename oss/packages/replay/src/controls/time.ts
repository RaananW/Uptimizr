const plural = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? "" : "s"}`;

function split(ms: number): [hours: number, minutes: number, seconds: number] {
  const total = Math.floor(Math.max(0, ms) / 1000);
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
}

/** `3:05`, or `1:03:05` from one hour on. */
export function clock(ms: number): string {
  const [hours, minutes, seconds] = split(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** `3 minutes 5 seconds`, for a screen reader, which may read `3:05` as a time of day. */
export function spokenTime(ms: number): string {
  const [hours, minutes, seconds] = split(ms);
  const parts = [
    hours > 0 && plural(hours, "hour"),
    minutes > 0 && plural(minutes, "minute"),
    (seconds > 0 || (hours === 0 && minutes === 0)) && plural(seconds, "second"),
  ];
  return parts.filter(Boolean).join(" ");
}
