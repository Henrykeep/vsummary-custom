// Minimal ES2022/ES2023 & Web API shims for older iPadOS Safari (14.x / 15.x / 16.x / 17.0-17.3)
// so opening a course never crashes on missing standard built-ins.

if (typeof Object.hasOwn !== "function") {
  Object.defineProperty(Object, "hasOwn", {
    configurable: true,
    writable: true,
    value(object, property) {
      if (object == null) {
        throw new TypeError("Cannot convert undefined or null to object");
      }
      return Object.prototype.hasOwnProperty.call(Object(object), property);
    },
  });
}

if (typeof Array.prototype.at !== "function") {
  Object.defineProperty(Array.prototype, "at", {
    configurable: true,
    writable: true,
    value(index) {
      const len = this.length >>> 0;
      const relative = Math.trunc(index) || 0;
      const k = relative >= 0 ? relative : len + relative;
      if (k < 0 || k >= len) return undefined;
      return this[k];
    },
  });
}

if (typeof String.prototype.at !== "function") {
  Object.defineProperty(String.prototype, "at", {
    configurable: true,
    writable: true,
    value(index) {
      const str = String(this);
      const relative = Math.trunc(index) || 0;
      const k = relative >= 0 ? relative : str.length + relative;
      if (k < 0 || k >= str.length) return undefined;
      return str.charAt(k);
    },
  });
}

if (typeof Array.prototype.findLast !== "function") {
  Object.defineProperty(Array.prototype, "findLast", {
    configurable: true,
    writable: true,
    value(predicate, thisArg) {
      for (let i = (this.length >>> 0) - 1; i >= 0; i -= 1) {
        const element = this[i];
        if (predicate.call(thisArg, element, i, this)) {
          return element;
        }
      }
      return undefined;
    },
  });
}

if (typeof Array.prototype.findLastIndex !== "function") {
  Object.defineProperty(Array.prototype, "findLastIndex", {
    configurable: true,
    writable: true,
    value(predicate, thisArg) {
      for (let i = (this.length >>> 0) - 1; i >= 0; i -= 1) {
        if (predicate.call(thisArg, this[i], i, this)) {
          return i;
        }
      }
      return -1;
    },
  });
}

// Safari < 15.4 (and non-HTTPS contexts) lack crypto.randomUUID while supporting getRandomValues.
if (
  typeof globalThis.crypto !== "undefined"
  && typeof globalThis.crypto.randomUUID !== "function"
  && typeof globalThis.crypto.getRandomValues === "function"
) {
  const randomUUID = () => {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
    return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
  };
  try {
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      configurable: true,
      writable: true,
      value: randomUUID,
    });
  } catch {
    const proto = Object.getPrototypeOf(globalThis.crypto);
    if (proto) {
      Object.defineProperty(proto, "randomUUID", {
        configurable: true,
        writable: true,
        value: randomUUID,
      });
    }
  }
}

// Safari < 17.4 lacks AbortSignal.any; provide a leak-free spec-compatible fallback.
if (typeof globalThis.AbortSignal === "function" && typeof globalThis.AbortSignal.any !== "function") {
  const anyFallback = function any(signals) {
    const controller = new AbortController();
    const list = Array.from(signals ?? []).filter(Boolean);
    const cleanups = [];
    const cleanupAll = () => {
      while (cleanups.length) {
        cleanups.pop()();
      }
    };
    for (const signal of list) {
      if (signal.aborted) {
        cleanupAll();
        controller.abort(signal.reason);
        return controller.signal;
      }
      const onAbort = () => {
        cleanupAll();
        controller.abort(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      cleanups.push(() => signal.removeEventListener("abort", onAbort));
    }
    return controller.signal;
  };
  anyFallback.__vsummaryPolyfill = true;
  Object.defineProperty(globalThis.AbortSignal, "any", {
    configurable: true,
    writable: true,
    value: anyFallback,
  });
}

// Safari < 16.4 lacks AbortSignal.timeout.
if (typeof globalThis.AbortSignal === "function" && typeof globalThis.AbortSignal.timeout !== "function") {
  Object.defineProperty(globalThis.AbortSignal, "timeout", {
    configurable: true,
    writable: true,
    value(ms) {
      const controller = new AbortController();
      setTimeout(() => {
        const error = typeof DOMException === "function"
          ? new DOMException("The operation timed out.", "TimeoutError")
          : new Error("The operation timed out.");
        controller.abort(error);
      }, ms);
      return controller.signal;
    },
  });
}

// Safari < 15.4 throws TypeError on { behavior: "instant" } in scrollIntoView / scrollTo / scrollBy.
if (typeof document !== "undefined" && typeof Element !== "undefined") {
  let supportsInstantScroll = true;
  try {
    const probe = document.createElement("div");
    probe.scrollTo?.({ top: 0, behavior: "instant" });
  } catch {
    supportsInstantScroll = false;
  }
  if (!supportsInstantScroll) {
    const normalizeScrollArg = (arg) => (
      arg && typeof arg === "object" && arg.behavior === "instant"
        ? { ...arg, behavior: "auto" }
        : arg
    );
    const wrapScrollMethod = (target, name) => {
      const original = target?.[name];
      if (typeof original !== "function") return;
      target[name] = function patchedScroll(...args) {
        if (args.length === 1 && args[0] && typeof args[0] === "object") {
          return original.call(this, normalizeScrollArg(args[0]));
        }
        return original.apply(this, args);
      };
    };
    wrapScrollMethod(Element.prototype, "scrollIntoView");
    wrapScrollMethod(Element.prototype, "scrollTo");
    wrapScrollMethod(Element.prototype, "scrollBy");
    wrapScrollMethod(window, "scrollTo");
    wrapScrollMethod(window, "scrollBy");
  }
}
