// Trap-safe WebAssembly UI host managing linear memory views, std.hot opaque handles,
// non-blocking browser fetch() / setTimeout() command execution, and DOM input/a11y sync.

import { DomA11yMirror } from "./hemoui-a11y.js";
import { Canvas2DRenderer, createRenderer } from "./hemoui-renderer.js";
import {
  BATCH_FLAG_REDUCED_MOTION,
  BATCH_FLAG_REDUCED_TRANSPARENCY,
  BATCH_FLAG_RESYNC_A11Y,
  CMD_HTTP_REQUEST,
  CMD_REGISTER_IMAGE_RGBA,
  CMD_REGISTER_IMAGE_URI,
  CMD_RELEASE_IMAGE,
  CMD_REQUEST_REDRAW,
  CMD_SET_CLIPBOARD,
  CMD_SET_CURSOR,
  CMD_SET_IME_AREA,
  CMD_SET_TIMER,
  CURSOR_NOT_ALLOWED,
  CURSOR_POINTER,
  CURSOR_TEXT,
  EV_FRAME_TICK,
  EV_HTTP_RESPONSE,
  EV_IME_CANCEL,
  EV_IME_COMMIT,
  EV_IME_PREEDIT,
  EV_KEY_DOWN,
  EV_POINTER_DOWN,
  EV_POINTER_MOVE,
  EV_POINTER_UP,
  EV_SCROLL,
  EV_TIMER_FIRED,
  EV_WINDOW_RESIZED,
  decodeFramePacket,
  encodeEventBatch,
  mapDomButtonToWire,
  mapDomKeyToWire,
} from "./hemoui-wire.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: false });

function cursorCss(cursor) {
  switch (cursor) {
    case CURSOR_POINTER: return "pointer";
    case CURSOR_TEXT: return "text";
    case CURSOR_NOT_ALLOWED: return "not-allowed";
    default: return "default";
  }
}

export class HemoUiHost {
  constructor(wasmModule, options = {}) {
    this.wasmModule = wasmModule;
    this.options = options;
    this.fetchImpl = options.fetch ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
    this.setTimeoutImpl = options.setTimeout ?? globalThis.setTimeout.bind(globalThis);
    this.clearTimeoutImpl = options.clearTimeout ?? globalThis.clearTimeout.bind(globalThis);
    this.rafImpl = options.requestAnimationFrame ?? (
      typeof globalThis.requestAnimationFrame === "function"
        ? globalThis.requestAnimationFrame.bind(globalThis)
        : (fn) => this.setTimeoutImpl(fn, 16)
    );
    this.cancelRafImpl = options.cancelAnimationFrame ?? (
      typeof globalThis.cancelAnimationFrame === "function"
        ? globalThis.cancelAnimationFrame.bind(globalThis)
        : (id) => this.clearTimeoutImpl(id)
    );
    this.nowImpl = options.now ?? (
      typeof globalThis.performance?.now === "function"
        ? () => globalThis.performance.now()
        : () => Date.now()
    );

    this.renderer = options.renderer ?? null;
    this.a11y = options.a11y ?? null;
    this.surfaceCanvas = options.surfaceCanvas ?? null;
    this.container = options.container ?? null;
    this.loadImageImpl = options.loadImage ?? null;

    this.width = options.width ?? 800;
    this.height = options.height ?? 600;
    this.dpr = options.dpr ?? (typeof globalThis.devicePixelRatio === "number" ? globalThis.devicePixelRatio : 1);

    this.instance = null;
    this.exports = null;
    this.memory = null;
    this.handle = 0n;
    this.poisoned = false;
    this.destroyed = false;
    this.generation = 0;
    this.recoveryCount = 0;
    this.lastFrame = null;

    this._inPtr = 0;
    this._inCap = 0;
    this._outPtr = 0;
    this._outCap = 0;

    this._queuedEvents = [];
    this._forceA11yResync = true;
    this._scheduledRaf = null;
    this._timers = new Map();
    this._fetches = new Map();
    this._imageTokens = new Map();
    this._imageFetches = new Map();
    this._ownedBitmaps = new Map();
    this._nextImageToken = 1;
    this._domCleanups = [];
    this._mediaCleanups = [];
    this._composing = false;
    this._reducedMotion = false;
    this._reducedTransparency = false;
    this._prefsDirty = false;
    this._animating = false;
    this._lastAnimTimeMs = null;
    this._initMediaPreferences(options);
  }

  _initMediaPreferences(options) {
    const matchMediaFn = options.matchMedia ?? (
      typeof globalThis.matchMedia === "function"
        ? globalThis.matchMedia.bind(globalThis)
        : null
    );
    const bindPref = (explicitVal, query, onChange) => {
      if (typeof explicitVal === "boolean") {
        onChange(explicitVal, false);
        return;
      }
      if (!matchMediaFn) return;
      try {
        const mql = matchMediaFn(query);
        if (!mql) return;
        onChange(!!mql.matches, false);
        const listener = (ev) => onChange(!!ev.matches, true);
        if (typeof mql.addEventListener === "function") {
          mql.addEventListener("change", listener);
          this._mediaCleanups.push(() => mql.removeEventListener("change", listener));
        } else if (typeof mql.addListener === "function") {
          mql.addListener(listener);
          this._mediaCleanups.push(() => mql.removeListener(listener));
        }
      } catch {
        // Ignore unavailable matchMedia in non-browser runtimes
      }
    };
    bindPref(options.reducedMotion, "(prefers-reduced-motion: reduce)", (val, dirty) => {
      this._reducedMotion = val;
      if (dirty) {
        this._prefsDirty = true;
        this.scheduleFrame();
      }
    });
    bindPref(options.reducedTransparency, "(prefers-reduced-transparency: reduce)", (val, dirty) => {
      this._reducedTransparency = val;
      if (this.renderer) {
        if (typeof this.renderer.setReducedTransparency === "function") {
          this.renderer.setReducedTransparency(val);
        } else {
          this.renderer.reducedTransparency = val;
        }
      }
      if (dirty) {
        this._prefsDirty = true;
        this.scheduleFrame();
      }
    });
  }

  static async fromSource(source, options = {}) {
    let wasmModule;
    if (source instanceof WebAssembly.Module) {
      wasmModule = source;
    } else if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
      wasmModule = await WebAssembly.compile(source);
    } else if (typeof source === "string") {
      const fetchFn = options.fetch ?? globalThis.fetch;
      const resp = await fetchFn(source);
      if (!resp.ok) {
        throw new Error(`Failed to fetch Wasm module '${source}': HTTP ${resp.status}`);
      }
      const bytes = await resp.arrayBuffer();
      wasmModule = await WebAssembly.compile(bytes);
    } else {
      throw new TypeError("HemoUiHost.fromSource expects a URL, Uint8Array, ArrayBuffer, or WebAssembly.Module");
    }

    const host = new HemoUiHost(wasmModule, options);
    await host._instantiateFresh();
    return host;
  }

  _buildImports() {
    return {
      env: {
        hemoui_measure_text: (ptr, len, fontSize, outWPtr, outHPtr) => {
          if (!this.memory) return 0;
          const memU8 = new Uint8Array(this.memory.buffer);
          const uPtr = ptr >>> 0;
          const uLen = len >>> 0;
          const text = uLen > 0 ? textDecoder.decode(memU8.subarray(uPtr, uPtr + uLen)) : "";
          const measured = this.renderer
            ? this.renderer.measureText(text, fontSize, false, 500)
            : { w: text.length * fontSize * 0.6, h: fontSize * 1.4 };
          const view = new DataView(this.memory.buffer);
          view.setFloat32(outWPtr >>> 0, measured.w, true);
          view.setFloat32(outHPtr >>> 0, measured.h, true);
          return 1;
        },
        hemoui_measure_text_styled: (ptr, len, fontSize, weight, mono, outWPtr, outHPtr) => {
          if (!this.memory) return 0;
          const memU8 = new Uint8Array(this.memory.buffer);
          const uPtr = ptr >>> 0;
          const uLen = len >>> 0;
          const text = uLen > 0 ? textDecoder.decode(memU8.subarray(uPtr, uPtr + uLen)) : "";
          const isMono = Boolean(mono);
          const safeWeight = weight >>> 0;
          const measured = this.renderer
            ? this.renderer.measureText(text, fontSize, isMono, safeWeight)
            : { w: text.length * fontSize * 0.6, h: fontSize * 1.4 };
          const view = new DataView(this.memory.buffer);
          view.setFloat32(outWPtr >>> 0, measured.w, true);
          view.setFloat32(outHPtr >>> 0, measured.h, true);
          return 1;
        },
      },
    };
  }

  async _instantiateFresh() {
    this.generation++;
    this.poisoned = false;
    this._inPtr = 0;
    this._inCap = 0;
    this._outPtr = 0;
    this._outCap = 0;

    const instance = await WebAssembly.instantiate(this.wasmModule, this._buildImports());
    this.instance = instance;
    this.exports = instance.exports;
    this.memory = instance.exports.memory;

    if (typeof this.exports.__wasm_call_ctors === "function") {
      this.exports.__wasm_call_ctors();
    }

    const handle = this.exports.ui_init(this.width, this.height, this.dpr);
    this.handle = typeof handle === "bigint" ? handle : BigInt(handle);
    if (this.handle === 0n) {
      throw new Error("HemoUI Wasm ui_init returned null handle");
    }

    this._forceA11yResync = true;
    this._prefsDirty = true;
    if (this.renderer) {
      if (typeof this.renderer.setReducedTransparency === "function") {
        this.renderer.setReducedTransparency(this._reducedTransparency);
      } else {
        this.renderer.reducedTransparency = this._reducedTransparency;
      }
      this.renderer.resize(this.width, this.height, this.dpr);
    }
  }

  _cancelAsyncWork() {
    this._animating = false;
    this._lastAnimTimeMs = null;
    if (this._scheduledRaf !== null) {
      this.cancelRafImpl(this._scheduledRaf);
      this._scheduledRaf = null;
    }
    for (const timerHandle of this._timers.values()) {
      this.clearTimeoutImpl(timerHandle);
    }
    this._timers.clear();
    for (const ctrl of this._fetches.values()) {
      try {
        ctrl.abort();
      } catch {
        // Ignore abort errors
      }
    }
    this._fetches.clear();
    for (const ctrl of this._imageFetches.values()) {
      try {
        ctrl.abort();
      } catch {
        // Ignore abort errors
      }
    }
    this._imageFetches.clear();
    this._imageTokens.clear();
    for (const bmp of this._ownedBitmaps.values()) {
      try {
        if (typeof bmp?.close === "function") {
          bmp.close();
        }
      } catch {
        // Ignore close errors
      }
    }
    this._ownedBitmaps.clear();
  }

  // Per docs/blood/guide/ffi.md: once any Wasm export traps or throws, the instance is
  // poisoned and MUST NOT be re-entered (not even for blood_free/ui_drop). Discard and
  // re-instantiate cleanly from the cached WebAssembly.Module.
  async recoverFromTrap(cause) {
    this.poisoned = true;
    this._cancelAsyncWork();
    this.instance = null;
    this.exports = null;
    this.memory = null;
    this.handle = 0n;
    this._inPtr = 0;
    this._inCap = 0;
    this._outPtr = 0;
    this._outCap = 0;
    this._queuedEvents.length = 0;

    if (this.destroyed) return null;

    this.recoveryCount++;
    await this._instantiateFresh();
    if (typeof this.options.onTrapRecovery === "function") {
      this.options.onTrapRecovery(cause, this.recoveryCount);
    }
    return this.stepNow();
  }

  _ensureInBuffer(needed) {
    const size = Math.max(256, needed);
    if (this._inPtr !== 0 && this._inCap >= size) return this._inPtr;
    if (this._inPtr !== 0) {
      this.exports.blood_free(this._inPtr, this._inCap);
      this._inPtr = 0;
      this._inCap = 0;
    }
    const ptr = this.exports.blood_alloc(size, 16) >>> 0;
    if (ptr === 0) throw new Error(`blood_alloc failed for input buffer (${size} bytes)`);
    this._inPtr = ptr;
    this._inCap = size;
    return ptr;
  }

  _ensureOutBuffer(needed) {
    const size = Math.max(1024, needed);
    if (this._outPtr !== 0 && this._outCap >= size) return this._outPtr;
    if (this._outPtr !== 0) {
      this.exports.blood_free(this._outPtr, this._outCap);
      this._outPtr = 0;
      this._outCap = 0;
    }
    const ptr = this.exports.blood_alloc(size, 16) >>> 0;
    if (ptr === 0) throw new Error(`blood_alloc failed for output buffer (${size} bytes)`);
    this._outPtr = ptr;
    this._outCap = size;
    return ptr;
  }

  enqueueEvent(ev) {
    if (this.destroyed || this.poisoned) return;
    this._queuedEvents.push(ev);
    this.scheduleFrame();
  }

  scheduleFrame() {
    if (this.destroyed || this.poisoned || this._scheduledRaf !== null) return;
    this._scheduledRaf = this.rafImpl(() => {
      this._scheduledRaf = null;
      if (this._animating) {
        const now = this.nowImpl();
        const rawDt = this._lastAnimTimeMs !== null ? now - this._lastAnimTimeMs : 16;
        const dtMs = Math.max(0, Math.min(100, Number.isFinite(rawDt) ? rawDt : 16));
        this._lastAnimTimeMs = now;
        this._queuedEvents.push({ type: EV_FRAME_TICK, dtMs });
      }
      this.stepNow();
    });
  }

  // Executes queued events + one Wasm step synchronously; recovers cleanly if Wasm traps.
  stepNow() {
    if (this.destroyed || this.poisoned || !this.exports) return null;

    try {
      if (this._queuedEvents.length > 0 || this._forceA11yResync || this._prefsDirty) {
        let flags = this._forceA11yResync ? BATCH_FLAG_RESYNC_A11Y : 0;
        if (this._reducedMotion) flags |= BATCH_FLAG_REDUCED_MOTION;
        if (this._reducedTransparency) flags |= BATCH_FLAG_REDUCED_TRANSPARENCY;
        const batch = encodeEventBatch(this._queuedEvents, flags);
        this._queuedEvents.length = 0;
        this._forceA11yResync = false;
        this._prefsDirty = false;

        const ptr = this._ensureInBuffer(batch.length);
        // Always re-acquire Uint8Array view in case blood_alloc triggered memory.grow.
        new Uint8Array(this.memory.buffer).set(batch, ptr);
        const rc = this.exports.ui_push_events(this.handle, ptr, batch.length);
        if (rc < 0 && typeof this.options.onWireError === "function") {
          this.options.onWireError(rc);
        }
      }

      const frameLen = this.exports.ui_step(this.handle) >>> 0;
      if (frameLen === 0) return null;

      const outPtr = this._ensureOutBuffer(frameLen);
      const copied = this.exports.ui_read_output(this.handle, outPtr, frameLen) >>> 0;
      if (copied !== frameLen) {
        throw new Error(`HemoUI ui_read_output short copy (${copied} != ${frameLen})`);
      }

      // Copy out of Wasm linear memory before executing host commands or re-entrancy.
      const packetBytes = new Uint8Array(this.memory.buffer, outPtr, frameLen).slice();
      const packet = decodeFramePacket(packetBytes);
      this.lastFrame = packet;

      if (this.renderer) {
        this.renderer.render(packet);
      }
      if (this.a11y) {
        this.a11y.applyFrame(packet);
      }
      this._executeHostCmds(packet.cmds);
      if (typeof this.options.onFrame === "function") {
        this.options.onFrame(packet);
      }

      if (packet.header.needsRedraw) {
        if (!this._animating) {
          this._animating = true;
          this._lastAnimTimeMs = this.nowImpl();
        }
        this.scheduleFrame();
      } else {
        this._animating = false;
        this._lastAnimTimeMs = null;
      }
      return packet;
    } catch (err) {
      // Trigger async discard + re-instantiation without re-entering poisoned Wasm.
      this.recoverFromTrap(err);
      return null;
    }
  }

  // Calls an arbitrary Wasm export safely; on trap, discards & re-instantiates cleanly.
  async callTrappableForTest(fn) {
    if (this.destroyed || this.poisoned || !this.exports) return { trapped: false, recovered: false };
    try {
      fn(this.exports, this.handle);
      return { trapped: false, recovered: false };
    } catch (err) {
      const frame = await this.recoverFromTrap(err);
      return { trapped: true, recovered: frame !== null, error: err, frame };
    }
  }

  _executeHostCmds(cmds) {
    const gen = this.generation;
    for (let i = 0; i < cmds.length; i++) {
      const cmd = cmds[i];
      switch (cmd.tag) {
        case CMD_SET_CURSOR:
          if (this.surfaceCanvas && this.surfaceCanvas.style) {
            this.surfaceCanvas.style.cursor = cursorCss(cmd.cursor);
          }
          break;
        case CMD_SET_CLIPBOARD:
          if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(cmd.text).catch(() => {});
          }
          break;
        case CMD_SET_IME_AREA:
          if (this.a11y) {
            this.a11y.setImeArea(cmd.rect);
            if (typeof this.a11y.imeInput?.focus === "function") {
              this.a11y.imeInput.focus({ preventScroll: true });
            }
          }
          break;
        case CMD_HTTP_REQUEST:
          this._runHttpRequest(cmd, gen);
          break;
        case CMD_SET_TIMER:
          this._runTimer(cmd, gen);
          break;
        case CMD_REQUEST_REDRAW:
          this.scheduleFrame();
          break;
        case CMD_REGISTER_IMAGE_URI:
          this._runRegisterImageUri(cmd, gen);
          break;
        case CMD_REGISTER_IMAGE_RGBA:
          this._invalidateImage(cmd.image);
          this.renderer?.setImageRgba?.(cmd.image, cmd.width, cmd.height, cmd.pixels);
          break;
        case CMD_RELEASE_IMAGE:
          this._invalidateImage(cmd.image);
          this.renderer?.removeImage?.(cmd.image);
          break;
        default:
          break;
      }
    }
  }

  _invalidateImage(imageId) {
    const token = this._nextImageToken++;
    this._imageTokens.set(imageId, token);
    const ctrl = this._imageFetches.get(imageId);
    if (ctrl) {
      this._imageFetches.delete(imageId);
      try {
        ctrl.abort();
      } catch {
        // Ignore abort errors
      }
    }
    const bmp = this._ownedBitmaps.get(imageId);
    if (bmp) {
      this._ownedBitmaps.delete(imageId);
      try {
        if (typeof bmp.close === "function") {
          bmp.close();
        }
      } catch {
        // Ignore close errors
      }
    }
    return token;
  }

  async _loadUriImage(uri, signal) {
    if (signal?.aborted) return null;

    if (this.fetchImpl) {
      const fetchOpts = signal ? { signal } : {};
      const resp = await this.fetchImpl(uri, fetchOpts);
      if (!resp || !resp.ok) {
        throw new Error(`Failed to fetch image '${uri}': HTTP ${resp?.status ?? 0}`);
      }
      if (signal?.aborted) return null;
      if (typeof resp.blob === "function" && typeof globalThis.createImageBitmap === "function") {
        const blob = await resp.blob();
        if (signal?.aborted) return null;
        try {
          return await globalThis.createImageBitmap(blob);
        } catch {
          // Fall through to HTMLImageElement fallback (e.g., SVG URIs)
        }
      }
    }

    const ImageCtor = typeof globalThis.Image === "function" ? globalThis.Image : null;
    const img = ImageCtor
      ? new ImageCtor()
      : this.container?.ownerDocument?.createElement?.("img") ?? null;
    if (!img) return null;

    return await new Promise((resolve, reject) => {
      if (signal?.aborted) {
        resolve(null);
        return;
      }
      const cleanup = () => {
        img.onload = null;
        img.onerror = null;
        if (signal && typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
      };
      const onAbort = () => {
        cleanup();
        resolve(null);
      };
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      img.onload = () => {
        cleanup();
        if (signal?.aborted) {
          resolve(null);
          return;
        }
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          resolve(img);
        } else {
          reject(new Error(`Decoded image '${uri}' has zero dimensions`));
        }
      };
      img.onerror = () => {
        cleanup();
        reject(new Error(`Failed to decode image '${uri}'`));
      };
      img.src = uri;
    });
  }

  _runRegisterImageUri(cmd, gen) {
    const imageId = cmd.image;
    const token = this._invalidateImage(imageId);
    this.renderer?.removeImage?.(imageId);

    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (ctrl) this._imageFetches.set(imageId, ctrl);

    const loader = typeof this.loadImageImpl === "function"
      ? () => this.loadImageImpl(cmd.uri, { imageId, signal: ctrl?.signal })
      : () => this._loadUriImage(cmd.uri, ctrl?.signal);

    Promise.resolve()
      .then(() => {
        if (
          this.destroyed ||
          this.poisoned ||
          this.generation !== gen ||
          this._imageTokens.get(imageId) !== token ||
          ctrl?.signal?.aborted
        ) {
          return null;
        }
        return loader();
      })
      .then((drawable) => {
        if (ctrl && this._imageFetches.get(imageId) === ctrl) {
          this._imageFetches.delete(imageId);
        }
        const isCurrent =
          !this.destroyed &&
          !this.poisoned &&
          this.generation === gen &&
          this._imageTokens.get(imageId) === token;
        if (!isCurrent || !drawable) {
          if (drawable && typeof drawable.close === "function") {
            try {
              drawable.close();
            } catch {
              // Ignore close errors
            }
          }
          return;
        }
        if (typeof drawable.close === "function") {
          this._ownedBitmaps.set(imageId, drawable);
        }
        this.renderer?.setImageDrawable?.(imageId, drawable);
        this.scheduleFrame();
      })
      .catch(() => {
        if (ctrl && this._imageFetches.get(imageId) === ctrl) {
          this._imageFetches.delete(imageId);
        }
      });
  }

  _runTimer(cmd, gen) {
    const key = cmd.timerId.toString();
    const delay = Math.max(0, Number.isFinite(cmd.delayMs) ? cmd.delayMs : 0);
    const id = this.setTimeoutImpl(() => {
      this._timers.delete(key);
      if (this.destroyed || this.poisoned || this.generation !== gen) return;
      this.enqueueEvent({ type: EV_TIMER_FIRED, timerId: cmd.timerId });
    }, delay);
    this._timers.set(key, id);
  }

  _runHttpRequest(cmd, gen) {
    const key = cmd.reqId.toString();
    if (!this.fetchImpl) {
      this.enqueueEvent({
        type: EV_HTTP_RESPONSE,
        reqId: cmd.reqId,
        status: 0,
        body: textEncoder.encode("fetch unavailable in host environment"),
      });
      return;
    }

    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (ctrl) this._fetches.set(key, ctrl);

    const fetchOpts = { method: cmd.method || "GET" };
    if (ctrl) fetchOpts.signal = ctrl.signal;

    Promise.resolve()
      .then(() => this.fetchImpl(cmd.url, fetchOpts))
      .then(async (resp) => {
        const status = typeof resp.status === "number" ? resp.status >>> 0 : 0;
        let bodyBytes;
        if (typeof resp.arrayBuffer === "function") {
          bodyBytes = new Uint8Array(await resp.arrayBuffer());
        } else if (typeof resp.text === "function") {
          bodyBytes = textEncoder.encode(await resp.text());
        } else {
          bodyBytes = new Uint8Array(0);
        }
        return { status, bodyBytes };
      })
      .then(({ status, bodyBytes }) => {
        this._fetches.delete(key);
        if (this.destroyed || this.poisoned || this.generation !== gen) return;
        this.enqueueEvent({
          type: EV_HTTP_RESPONSE,
          reqId: cmd.reqId,
          status,
          body: bodyBytes,
        });
      })
      .catch((err) => {
        this._fetches.delete(key);
        if (this.destroyed || this.poisoned || this.generation !== gen) return;
        if (ctrl?.signal?.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.enqueueEvent({
          type: EV_HTTP_RESPONSE,
          reqId: cmd.reqId,
          status: 0,
          body: textEncoder.encode(msg),
        });
      });
  }

  attachDom(container, surfaceCanvas, a11y) {
    this.container = container;
    this.surfaceCanvas = surfaceCanvas;
    this.a11y = a11y;

    const getLocalPos = (ev) => {
      const rect = container.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    };

    const add = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      this._domCleanups.push(() => target.removeEventListener(type, fn, opts));
    };

    add(container, "pointermove", (ev) => {
      const pos = getLocalPos(ev);
      this.enqueueEvent({ type: EV_POINTER_MOVE, x: pos.x, y: pos.y, mods: ev });
    });

    add(container, "pointerdown", (ev) => {
      const pos = getLocalPos(ev);
      if (typeof container.focus === "function") {
        container.focus({ preventScroll: true });
      }
      this.enqueueEvent({
        type: EV_POINTER_DOWN,
        x: pos.x,
        y: pos.y,
        button: mapDomButtonToWire(ev.button),
        clickCount: ev.detail > 0 ? Math.min(255, ev.detail) : 1,
        mods: ev,
      });
    });

    add(container, "pointerup", (ev) => {
      const pos = getLocalPos(ev);
      this.enqueueEvent({
        type: EV_POINTER_UP,
        x: pos.x,
        y: pos.y,
        button: mapDomButtonToWire(ev.button),
        mods: ev,
      });
    });

    add(container, "contextmenu", (ev) => {
      ev.preventDefault();
    });

    add(container, "wheel", (ev) => {
      ev.preventDefault();
      const pos = getLocalPos(ev);
      this.enqueueEvent({
        type: EV_SCROLL,
        x: pos.x,
        y: pos.y,
        dx: ev.deltaX,
        dy: ev.deltaY,
        mods: ev,
      });
    }, { passive: false });

    const onKeyDown = (ev) => {
      if (this._composing || ev.isComposing) return;
      const mapped = mapDomKeyToWire(ev.key);
      if (!mapped) return;
      if (
        ev.key === "Tab" ||
        ev.key === "Backspace" ||
        ev.key === " " ||
        ev.key === "ArrowLeft" ||
        ev.key === "ArrowRight" ||
        ev.key === "Home" ||
        ev.key === "End" ||
        ((ev.ctrlKey || ev.metaKey) && (ev.key.toLowerCase() === "s" || ev.key.toLowerCase() === "a"))
      ) {
        ev.preventDefault();
      }
      this.enqueueEvent({
        type: EV_KEY_DOWN,
        keyKind: mapped.kind,
        ch: mapped.ch,
        mods: ev,
        repeat: !!ev.repeat,
      });
    };
    add(container, "keydown", onKeyDown);

    if (a11y?.imeInput) {
      const ime = a11y.imeInput;
      add(ime, "compositionstart", () => {
        this._composing = true;
      });
      add(ime, "compositionupdate", (ev) => {
        const text = ev.data ?? "";
        const byteLen = textEncoder.encode(text).length;
        this.enqueueEvent({ type: EV_IME_PREEDIT, text, cursorByte: byteLen });
      });
      add(ime, "compositionend", (ev) => {
        this._composing = false;
        const text = ev.data ?? "";
        ime.value = "";
        if (text.length > 0) {
          this.enqueueEvent({ type: EV_IME_COMMIT, text });
        } else {
          this.enqueueEvent({ type: EV_IME_CANCEL });
        }
      });
    }

    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = Math.max(1, entry.contentRect.width);
          const h = Math.max(1, entry.contentRect.height);
          const dpr = typeof globalThis.devicePixelRatio === "number" ? globalThis.devicePixelRatio : 1;
          this.resize(w, h, dpr);
        }
      });
      ro.observe(container);
      this._domCleanups.push(() => ro.disconnect());
    }
  }

  resize(width, height, dpr = this.dpr) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    if (this.renderer) {
      this.renderer.resize(this.width, this.height, this.dpr);
    }
    this.enqueueEvent({
      type: EV_WINDOW_RESIZED,
      width: this.width,
      height: this.height,
      scale: this.dpr,
    });
    if (!this.destroyed && !this.poisoned && this.instance) {
      this.stepNow();
    }
  }

  fallbackToCanvas2D() {
    if (!this.surfaceCanvas || !this.container) return;
    if (this.renderer && this.renderer.backendName === "canvas2d") return;
    const oldRenderer = this.renderer;
    const cachedImages = typeof oldRenderer?.exportImages === "function"
      ? oldRenderer.exportImages()
      : null;
    const doc = this.container.ownerDocument;
    const newCanvas = doc.createElement("canvas");
    newCanvas.style.position = "absolute";
    newCanvas.style.inset = "0";
    newCanvas.style.display = "block";
    newCanvas.setAttribute("aria-hidden", "true");
    this.container.insertBefore(newCanvas, this.surfaceCanvas);
    if (oldRenderer?.textCanvas?.parentNode) {
      oldRenderer.textCanvas.parentNode.removeChild(oldRenderer.textCanvas);
    }
    if (this.surfaceCanvas.parentNode) {
      this.surfaceCanvas.parentNode.removeChild(this.surfaceCanvas);
    }
    oldRenderer?.destroy();
    this.surfaceCanvas = newCanvas;
    this.renderer = new Canvas2DRenderer(newCanvas, {
      ...this.options,
      reducedTransparency: this._reducedTransparency,
    });
    if (cachedImages && typeof this.renderer.importImages === "function") {
      this.renderer.importImages(cachedImages);
    }
    this.renderer.resize(this.width, this.height, this.dpr);
    if (this.lastFrame) {
      this.renderer.render(this.lastFrame);
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this._cancelAsyncWork();
    for (const fn of this._domCleanups) fn();
    this._domCleanups.length = 0;
    for (const fn of this._mediaCleanups) fn();
    this._mediaCleanups.length = 0;

    if (!this.poisoned && this.exports) {
      try {
        if (this._inPtr !== 0) this.exports.blood_free(this._inPtr, this._inCap);
        if (this._outPtr !== 0) this.exports.blood_free(this._outPtr, this._outCap);
        if (this.handle !== 0n && typeof this.exports.ui_drop === "function") {
          this.exports.ui_drop(this.handle);
        }
      } catch {
        // Never re-enter a trapping Wasm instance during teardown
      }
    }
    this.renderer?.destroy();
    this.a11y?.destroy();
    this.instance = null;
    this.exports = null;
    this.memory = null;
    this.handle = 0n;
  }
}

export async function mountHemoUi(container, wasmSource, options = {}) {
  container.style.position = container.style.position || "relative";
  if (!container.hasAttribute("tabindex")) {
    container.setAttribute("tabindex", "0");
  }
  const rect = container.getBoundingClientRect();
  const width = options.width ?? (rect.width > 0 ? rect.width : 800);
  const height = options.height ?? (rect.height > 0 ? rect.height : 600);
  const dpr = options.dpr ?? (typeof globalThis.devicePixelRatio === "number" ? globalThis.devicePixelRatio : 1);

  let hostRef = null;
  const { renderer, surfaceCanvas } = await createRenderer(container, {
    ...options,
    onDeviceLost: () => {
      if (hostRef) hostRef.fallbackToCanvas2D();
    },
  });
  const a11y = new DomA11yMirror(container, {
    document: container.ownerDocument,
    appLabel: options.appLabel,
  });

  const host = await HemoUiHost.fromSource(wasmSource, {
    ...options,
    width,
    height,
    dpr,
    renderer,
    a11y,
    surfaceCanvas,
    container,
  });
  if (typeof renderer.setReducedTransparency === "function") {
    renderer.setReducedTransparency(host._reducedTransparency);
  } else {
    renderer.reducedTransparency = host._reducedTransparency;
  }
  hostRef = host;
  host.attachDom(container, surfaceCanvas, a11y);
  host.stepNow();
  return host;
}
