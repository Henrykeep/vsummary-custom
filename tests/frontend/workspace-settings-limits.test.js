import { describe, expect, it } from "vitest";
import { normalizeUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiNormalizer";
import { clampVisualInputImages, MAX_VISUAL_INPUT_IMAGES } from "../../src/frontend/src/local-features/workspace/model/workspaceSettingLimits";

describe("workspace setting limits", () => {
  it.each([
    [undefined, 10],
    [null, 10],
    ["not-a-number", 10],
    [-4, 1],
    [0, 1],
    [1, 1],
    [10.9, 10],
    [20, 20],
    [21, 20],
    [999, 20],
  ])("normalizes the multimodal image count from %s to %s", (value, expected) => {
    expect(clampVisualInputImages(value)).toBe(expected);
    expect(normalizeUiSettings({ maxVisualInputImages: value }).maxVisualInputImages).toBe(expected);
  });

  it("keeps the shared frontend limit aligned with the backend contract", () => {
    expect(MAX_VISUAL_INPUT_IMAGES).toBe(20);
  });
});
