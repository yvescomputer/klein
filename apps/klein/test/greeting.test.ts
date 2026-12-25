import { describe, expect, it } from "vitest";
import { greeting } from "../src/renderer/ui/greeting.js";

/** 2026-06-01 is a Monday. */
const at = (day: number, hour: number) => greeting(new Date(2026, 5, day, hour, 30));

describe("the line on a new chat", () => {
  it("follows the hour", () => {
    expect([0, 5, 9, 14, 20, 23].map((hour) => at(3, hour))).toEqual(
      ["What's keeping you up tonight?", "You're up early. What's first?", "Good morning. What's on today?", "Good afternoon. What's next?", "Good evening. What are we working on?", "It's getting late. One last thing?"]);
  });

  it("knows the days that feel different", () => {
    expect([at(1, 9), at(5, 14), at(5, 16), at(5, 19), at(6, 9), at(7, 9)]).toEqual(
      ["A new week. Where do we start?", "Good afternoon. What's next?", "Almost the weekend. What's left?", "Friday evening. One more thing?", "Saturday morning. What are we making?", "Sunday morning. What's on your mind?"]);
  });

  it("greets the new year once it's light, not in the night before", () => {
    expect(greeting(new Date(2027, 0, 1, 2))).toBe("What's keeping you up tonight?");
    expect(greeting(new Date(2027, 0, 1, 10))).toBe("Happy New Year. What's first?");
    expect(greeting(new Date(2027, 0, 2, 10))).toBe("Saturday morning. What are we making?");
  });
});
