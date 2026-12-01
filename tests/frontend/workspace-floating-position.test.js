import { describe, expect, it } from "vitest";
import { getFloatingPosition } from "@workspace/shared/lib/floatingPosition";

const standard = {
  triggerBounds: { left: 100, right: 220, top: 200, bottom: 240 },
  menuWidth: 200, menuHeight: 100, viewportWidth: 600, viewportHeight: 800,
};

describe("workspace floating surface geometry", () => {
  it("keeps start and end alignment with the same eight-pixel gap", () => {
    expect(getFloatingPosition(standard)).toEqual({ left: 100, top: 248, maxHeight: 536 });
    expect(getFloatingPosition({ ...standard, align: "end" })).toEqual({ left: 20, top: 248, maxHeight: 536 });
  });

  it("preserves a preferred top placement when it fits", () => {
    expect(getFloatingPosition({ ...standard, placement: "top" })).toEqual({ left: 100, top: 92, maxHeight: 176 });
  });

  it("flips up near the bottom and flips down near the top", () => {
    expect(getFloatingPosition({ ...standard, menuHeight: 160,
      triggerBounds: { left: 100, right: 220, top: 700, bottom: 740 } }))
      .toEqual({ left: 100, top: 532, maxHeight: 676 });
    expect(getFloatingPosition({ ...standard, menuHeight: 160, placement: "top",
      triggerBounds: { left: 100, right: 220, top: 50, bottom: 90 } }))
      .toEqual({ left: 100, top: 98, maxHeight: 686 });
  });

  it("uses the larger remaining space and bounds tall menus on short viewports", () => {
    const position = getFloatingPosition({ ...standard, menuWidth: 320, menuHeight: 600,
      viewportWidth: 390, viewportHeight: 300,
      triggerBounds: { left: 20, right: 120, top: 120, bottom: 160 } });
    expect(position).toEqual({ left: 20, top: 168, maxHeight: 116 });
    expect(position.top + position.maxHeight).toBe(284);
  });

  it("keeps narrow-viewport menus within both horizontal edges", () => {
    expect(getFloatingPosition({ ...standard, menuWidth: 320, viewportWidth: 390,
      triggerBounds: { left: 360, right: 380, top: 200, bottom: 240 } }).left).toBe(54);
    expect(getFloatingPosition({ ...standard, menuWidth: 320, viewportWidth: 390, align: "end",
      triggerBounds: { left: 20, right: 40, top: 200, bottom: 240 } }).left).toBe(16);
  });
});
