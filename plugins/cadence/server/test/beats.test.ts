/** Tests for the pure beat-grid helpers (snapping is server-side arithmetic, never LLM work). */
import { describe, it, expect } from "vitest";
import { nearestBeat } from "../src/sensors/audio.js";

describe("nearestBeat", () => {
  const grid = [16.486, 16.997, 17.485, 17.949, 103.398, 133.608];

  it("snaps to the closest beat on either side", () => {
    expect(nearestBeat(grid, 17.0)).toBe(16.997);
    expect(nearestBeat(grid, 17.3)).toBe(17.485);
    expect(nearestBeat(grid, 100)).toBe(103.398);
  });

  it("returns exact matches unchanged", () => {
    expect(nearestBeat(grid, 103.398)).toBe(103.398);
  });

  it("clamps to the grid edges for out-of-range timestamps", () => {
    expect(nearestBeat(grid, 0)).toBe(16.486);
    expect(nearestBeat(grid, 999)).toBe(133.608);
  });

  it("throws on an empty grid", () => {
    expect(() => nearestBeat([], 10)).toThrow(/empty beat grid/);
  });
});
