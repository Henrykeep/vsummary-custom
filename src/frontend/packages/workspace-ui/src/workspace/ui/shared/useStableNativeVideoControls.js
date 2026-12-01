import { useEffect, useState } from "react";

export function useStableNativeVideoControls(stageRef, { enabled, resetKey, settleDelay = 80 }) {
  const [visible, setVisible] = useState(() => !enabled);

  useEffect(() => {
    if (!enabled) {
      setVisible(false);
      return undefined;
    }
    const stage = stageRef.current;
    if (!stage) {
      setVisible(false);
      return undefined;
    }

    let timer = 0;
    let frame = 0;
    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setVisible(true));
      });
    };
    const hideUntilStable = () => {
      setVisible(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(reveal, settleDelay);
    };

    hideUntilStable();
    const observer = new ResizeObserver(hideUntilStable);
    observer.observe(stage);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [enabled, resetKey, settleDelay, stageRef]);

  return visible;
}
