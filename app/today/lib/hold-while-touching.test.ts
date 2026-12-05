// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetTouchTrackingForTests, trackTouches, whenNotTouching } from "./hold-while-touching";

function touch(type: "touchstart" | "touchend", fingers: number) {
  const event = new Event(type) as Event & { touches: { length: number } };
  Object.defineProperty(event, "touches", { value: { length: fingers } });
  window.dispatchEvent(event);
}

describe("whenNotTouching", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetTouchTrackingForTests();
  });

  it("resolves right away when nothing is touching the screen", async () => {
    trackTouches();
    await expect(whenNotTouching()).resolves.toBeUndefined();
  });

  it("holds the update until she lifts her finger and the scroll settles", async () => {
    vi.useFakeTimers();
    trackTouches();
    touch("touchstart", 1);
    let done = false;
    void whenNotTouching().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).toBe(false);

    window.dispatchEvent(new Event("scroll"));
    touch("touchend", 0);
    await vi.advanceTimersByTimeAsync(50);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
  });
});
