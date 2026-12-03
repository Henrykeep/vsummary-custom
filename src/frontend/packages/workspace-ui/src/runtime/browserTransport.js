let eventSourceModulePromise = null;
const RESPONSE_BODY_METHODS = ['arrayBuffer', 'blob', 'bytes', 'formData', 'json', 'text'];

// AbortSignal.any only landed in Safari 17.4 and this transport is the shared
// fetch path for every workspace request, so iOS < 17.4 needs a leak-free fallback.
function combineSignals(signals) {
  const list = [];
  for (const signal of signals) {
    if (signal) list.push(signal);
  }
  if (typeof AbortSignal.any === "function" && !AbortSignal.any.__vsummaryPolyfill) {
    const signal = AbortSignal.any(list);
    return { signal, cleanup: null };
  }
  const controller = new AbortController();
  for (const signal of list) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return { signal: controller.signal, cleanup: null };
    }
  }
  const cleanups = [];
  const cleanup = () => {
    while (cleanups.length) {
      cleanups.pop()();
    }
  };
  for (const signal of list) {
    const onAbort = () => {
      cleanup();
      controller.abort(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    cleanups.push(() => signal.removeEventListener("abort", onAbort));
  }
  return { signal: controller.signal, cleanup };
}

function wrapMethod(target, name, wrapper) {
  const original = target?.[name];
  if (typeof original !== 'function') return false;
  try {
    Object.defineProperty(target, name, {
      configurable: true,
      writable: true,
      value(...args) {
        return wrapper.call(this, original, args);
      },
    });
    return true;
  } catch {
    return false;
  }
}

function attachCleanupToResponse(response, cleanup) {
  if (!response || typeof response !== 'object') {
    cleanup();
    return response;
  }
  if (response.bodyUsed || response.status === 204 || response.status === 205 || response.status === 304) {
    cleanup();
    return response;
  }
  let pending = 1;
  const releaseOne = () => {
    pending -= 1;
    if (pending <= 0) cleanup();
  };
  const bindStream = (body, onSettled) => {
    if (!body || typeof body !== 'object') return;
    wrapMethod(body, 'getReader', function wrappedGetReader(original, args) {
      const reader = original.apply(this, args);
      const closedPromise = reader?.closed;
      if (closedPromise && typeof closedPromise.then === 'function') {
        let releasedWhileOpen = false;
        wrapMethod(reader, 'releaseLock', function wrappedReleaseLock(origRelease, releaseArgs) {
          const result = origRelease.apply(this, releaseArgs);
          // Per WHATWG Streams spec, releaseLock() rejects the existing `closed`
          // promise in-place iff the stream is still readable; once closed or
          // errored, releaseLock() replaces `reader.closed` with a fresh promise.
          if (this.closed === closedPromise) {
            releasedWhileOpen = true;
          }
          return result;
        });
        closedPromise.then(onSettled, () => {
          if (!releasedWhileOpen) onSettled();
        });
      }
      return reader;
    });
    wrapMethod(body, 'cancel', function wrappedCancel(original, args) {
      const result = original.apply(this, args);
      // Rejecting (e.g. locked stream) leaves the stream live; only settle on fulfillment.
      Promise.resolve(result).then(onSettled, () => {});
      return result;
    });
    wrapMethod(body, 'pipeTo', function wrappedPipeTo(original, args) {
      const result = original.apply(this, args);
      // Rejecting (e.g. locked stream or preventCancel sink failure) may leave the
      // source stream readable; only settle when the pipe completes.
      Promise.resolve(result).then(onSettled, () => {});
      return result;
    });
    wrapMethod(body, 'tee', function wrappedTee(original, args) {
      const [branch1, branch2] = original.apply(this, args);
      let branch1Done = false;
      let branch2Done = false;
      const done1 = () => {
        if (!branch1Done) {
          branch1Done = true;
          if (branch2Done) onSettled();
        }
      };
      const done2 = () => {
        if (!branch2Done) {
          branch2Done = true;
          if (branch1Done) onSettled();
        }
      };
      bindStream(branch1, done1);
      bindStream(branch2, done2);
      return [branch1, branch2];
    });
  };
  const bindResponse = (target) => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      releaseOne();
    };
    for (const method of RESPONSE_BODY_METHODS) {
      wrapMethod(target, method, function wrappedBodyRead(original, args) {
        const hadStream = Boolean(this.body && typeof this.body === 'object');
        const usableBefore = !this.bodyUsed && !this.body?.locked;
        const result = original.apply(this, args);
        Promise.resolve(result).then(settle, () => {
          // Only settle on rejection when this call actually consumed an unlocked,
          // undisturbed body (e.g. invalid JSON or mid-read stream error); lock
          // conflicts and already-disturbed streams must keep abort forwarding live.
          if (!hadStream || (usableBefore && this.bodyUsed === true)) {
            settle();
          }
        });
        return result;
      });
    }
    bindStream(target.body, settle);
    wrapMethod(target, 'clone', function wrappedClone(original, args) {
      const previousBody = this.body;
      const cloned = original.apply(this, args);
      pending += 1;
      // Response.clone() tees and replaces the original response's body stream;
      // re-bind the replacement stream so consuming the original branch via
      // getReader()/cancel()/pipeTo() still settles its reference count.
      if (this.body && this.body !== previousBody) {
        bindStream(this.body, settle);
      }
      bindResponse(cloned);
      return cloned;
    });
  };
  bindResponse(response);
  return response;
}
function loadFetchEventSource() {
  eventSourceModulePromise ??= import('@microsoft/fetch-event-source');
  return eventSourceModulePromise;
}

export function createScopedStorage(namespace, storage = window.localStorage) {
  if (!namespace) throw new Error('A workspace storage namespace is required.');
  return {
    getItem: key => storage.getItem(`${namespace}:${key}`),
    setItem: (key, value) => storage.setItem(`${namespace}:${key}`, value),
    removeItem: key => storage.removeItem(`${namespace}:${key}`),
  };
}

export function createBrowserTransport({ baseUrl = '', headers = () => ({}), resourceUrl = path => path } = {}) {
  let scope = new AbortController();
  const address = path => `${baseUrl}${path}`;
  async function request(path, options = {}) {
    const merged = new Headers(await headers());
    new Headers(options.headers).forEach((value, name) => merged.set(name, value));
    const combined = options.signal ? combineSignals([scope.signal, options.signal]) : null;
    try {
      const response = await fetch(address(path), {
        ...options, headers: merged, credentials: 'same-origin',
        signal: combined ? combined.signal : scope.signal,
      });
      return combined?.cleanup ? attachCleanupToResponse(response, combined.cleanup) : response;
    } catch (error) {
      combined?.cleanup?.();
      throw error;
    }
  }
  function subscribe(path) {
    const controller = new AbortController();
    const listeners = new Map();
    const connection = {
      readyState: 0,
      onerror: null,
      addEventListener(name, callback) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(callback);
      },
      close() { connection.readyState = 2; controller.abort(); },
    };
    const combined = combineSignals([scope.signal, controller.signal]);
    void loadFetchEventSource().then(({ fetchEventSource }) => {
      if (controller.signal.aborted || scope.signal.aborted) return;
      return fetchEventSource(address(path), {
      fetch: (_url, options) => request(path, options),
      signal: combined.signal,
      openWhenHidden: true,
      async onopen(response) {
        if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream')) {
          connection.readyState = 2;
          throw new Error(`Progress stream rejected: ${response.status}`);
        }
        connection.readyState = 1;
      },
      onmessage(message) {
        for (const callback of listeners.get(message.event || 'message') ?? []) {
          callback({ data: message.data, lastEventId: message.id });
        }
      },
      onclose() {
        if (!controller.signal.aborted) {
          connection.readyState = 2;
          connection.onerror?.(new Error('Progress stream closed before a terminal event.'));
        }
      },
      onerror(error) {
        if (controller.signal.aborted || scope.signal.aborted) throw error;
        connection.onerror?.(error);
        if (connection.readyState === 2) throw error;
        connection.readyState = 0;
      },
    });
    }).catch(error => {
      if (!controller.signal.aborted && !scope.signal.aborted) connection.onerror?.(error);
    }).finally(() => {
      combined.cleanup?.();
    });
    return connection;
  }
  return { fetch: request, subscribe, CLOSED: 2, resourceUrl: path => resourceUrl(address(path)), dispose: () => {scope.abort(); scope = new AbortController();} };
}
