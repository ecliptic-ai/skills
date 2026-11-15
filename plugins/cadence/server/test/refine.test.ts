/**
 * Tests for per-clip anchor refinement: retry scope and schema-enforced range.
 * Mocks the Gemini client at the files.ts module boundary so nothing hits the network.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../src/files.js", () => {
  const mockGenerate = vi.fn();
  return {
    client: () => ({
      models: { generateContent: mockGenerate },
      interactions: { create: vi.fn(), delete: vi.fn() },
      files: { get: vi.fn(), upload: vi.fn() },
    }),
    detectMimeType: () => "video/mp4",
    uploadAndWait: vi.fn(),
  };
});

import { refineAnchor } from "../src/sensors/reason.js";
import { client } from "../src/files.js";

const mockGen = (client() as any).models.generateContent;
const video = { name: "files/x", uri: "gs://x", mimeType: "video/mp4" };

// anchor 100 with the 1.25s window → excerpt [98.75, 101.25], length 2.5
describe("refineAnchor", () => {
  beforeEach(() => mockGen.mockReset());

  it("returns windowStart + offset for a valid response", async () => {
    mockGen.mockResolvedValue({ text: JSON.stringify({ offsetS: 1.2 }) });

    await expect(refineAnchor(video, 100, "impact", 189.6)).resolves.toBeCloseTo(99.95, 3);
    expect(mockGen).toHaveBeenCalledTimes(1);
  });

  it("retries only the failed call once, then succeeds", async () => {
    mockGen
      .mockResolvedValueOnce({ text: JSON.stringify({ offsetS: 3.05 }) }) // out of range
      .mockResolvedValueOnce({ text: JSON.stringify({ offsetS: 2.0 }) });

    await expect(refineAnchor(video, 100, "impact", 189.6)).resolves.toBeCloseTo(100.75, 3);
    expect(mockGen).toHaveBeenCalledTimes(2);
  });

  it("throws after two out-of-range attempts", async () => {
    mockGen.mockResolvedValue({ text: JSON.stringify({ offsetS: 9 }) });

    await expect(refineAnchor(video, 100, "impact", 189.6)).rejects.toThrow(/outside the excerpt/);
    expect(mockGen).toHaveBeenCalledTimes(2);
  });

  it("clamps the excerpt window at end-of-file and constrains offsetS in the schema", async () => {
    mockGen.mockResolvedValue({ text: JSON.stringify({ offsetS: 0.5 }) });

    // anchor 189.0 in a 189.6s video → window [187.75, 189.6], length 1.85
    await refineAnchor(video, 189.0, "finale", 189.6);

    const req = mockGen.mock.calls[0][0];
    expect(req.contents[0].parts[0].videoMetadata.endOffset).toBe("189.600s");
    const offsetSchema = req.config.responseJsonSchema.properties.offsetS;
    expect(offsetSchema.minimum).toBe(0);
    expect(offsetSchema.maximum).toBeCloseTo(1.85, 3);
  });
});
