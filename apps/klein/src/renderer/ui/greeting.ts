/** The line above a new chat's composer: the time of day and a question, as someone in the room would put it. */
export function greeting(now: Date): string {
  const hour = now.getHours();
  const day = now.getDay();
  if (now.getMonth() === 0 && now.getDate() === 1 && hour >= 5) return "Happy New Year. What's first?";
  if (hour < 5) return "What's keeping you up tonight?";
  if (hour < 7) return "You're up early. What's first?";
  if (hour < 12) {
    if (day === 1) return "A new week. Where do we start?";
    if (day === 6) return "Saturday morning. What are we making?";
    return day === 0 ? "Sunday morning. What's on your mind?" : "Good morning. What's on today?";
  }
  if (hour < 18) return day === 5 && hour >= 15 ? "Almost the weekend. What's left?" : "Good afternoon. What's next?";
  if (hour < 23) return day === 5 ? "Friday evening. One more thing?" : "Good evening. What are we working on?";
  return "It's getting late. One last thing?";
}
