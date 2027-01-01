/** "15:00" today, "Mon 15:00" this week, else the day. */
export function untilTime(at: number, now: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  return Math.abs(at - now) < 6 * 86_400_000
    ? `${date.toLocaleDateString([], { weekday: "short" })} ${time}`
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}
