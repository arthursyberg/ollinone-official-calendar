import type { Clock } from "../../src/clock.ts";

/** A clock that only moves when a test says so. */
export class TestClock implements Clock {
  #now: number;

  constructor(start: Date | string = "2026-06-15T09:00:00Z") {
    this.#now = new Date(start).getTime();
  }

  now(): Date {
    return new Date(this.#now);
  }

  advance(ms: number): void {
    this.#now += ms;
  }

  set(to: Date | string): void {
    this.#now = new Date(to).getTime();
  }
}
