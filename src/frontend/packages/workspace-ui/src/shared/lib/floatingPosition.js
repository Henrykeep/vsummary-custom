export function getFloatingPosition({
  triggerBounds, menuWidth, menuHeight, viewportWidth, viewportHeight,
  placement = "bottom", align = "start", edge = 16, gap = 8,
}) {
  const availableViewportHeight = Math.max(0, viewportHeight - edge * 2);
  const spaceBelow = Math.max(0, Math.min(availableViewportHeight, viewportHeight - triggerBounds.bottom - gap - edge));
  const spaceAbove = Math.max(0, Math.min(availableViewportHeight, triggerBounds.top - gap - edge));
  const fitsBelow = spaceBelow >= menuHeight;
  const fitsAbove = spaceAbove >= menuHeight;
  const openAbove = placement === "top"
    ? fitsAbove || (!fitsBelow && spaceAbove >= spaceBelow)
    : !fitsBelow && (fitsAbove || spaceAbove > spaceBelow);
  const availableHeight = (openAbove ? spaceAbove : spaceBelow) || availableViewportHeight;
  const visibleHeight = Math.min(menuHeight, availableHeight);
  const preferredTop = openAbove ? triggerBounds.top - gap - visibleHeight : triggerBounds.bottom + gap;
  const preferredLeft = align === "end" ? triggerBounds.right - menuWidth : triggerBounds.left;

  return {
    left: Math.max(edge, Math.min(preferredLeft, viewportWidth - menuWidth - edge)),
    top: Math.max(edge, Math.min(preferredTop, viewportHeight - edge - visibleHeight)),
    maxHeight: availableHeight,
  };
}
