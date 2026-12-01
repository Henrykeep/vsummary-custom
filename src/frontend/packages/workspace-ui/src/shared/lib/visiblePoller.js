export function createVisiblePoller({ read, onResult, onError, isActive = () => false,
  idleInterval = 60000, activeInterval = 1000, errorInterval = 15000,
  visibility = document, timer = window }) {
  let stopped = false;
  let timeoutId = null;
  let running = false;
  let refreshPending = false;

  function schedule(delay) {
    if (stopped || visibility.hidden) return;
    timeoutId = timer.setTimeout(poll, delay);
  }

  async function poll() {
    if (stopped || visibility.hidden) return;
    if (running) {
      refreshPending = true;
      return;
    }
    timeoutId = null;
    running = true;
    let interval = idleInterval;
    try {
      const result = await read();
      if (stopped) return;
      onResult?.(result);
      interval = isActive(result) ? activeInterval : idleInterval;
    } catch (error) {
      if (!stopped) onError?.(error);
      interval = errorInterval;
    } finally {
      running = false;
      if (refreshPending) {
        refreshPending = false;
        schedule(0);
      } else schedule(interval);
    }
  }

  function refresh() {
    if (timeoutId !== null) timer.clearTimeout(timeoutId);
    timeoutId = null;
    if (!visibility.hidden) poll();
  }

  visibility.addEventListener("visibilitychange", refresh);
  poll();
  return {
    refresh,
    stop() {
      stopped = true;
      if (timeoutId !== null) timer.clearTimeout(timeoutId);
      visibility.removeEventListener("visibilitychange", refresh);
    },
  };
}
