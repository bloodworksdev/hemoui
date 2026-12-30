import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  A11Y_ROLE_BUTTON,
  A11Y_ROLE_DIALOG,
  A11Y_ROLE_IMAGE,
  A11Y_ROLE_TEXT_INPUT,
  A11Y_UPSERT,
  BATCH_FLAG_REDUCED_MOTION,
  BATCH_FLAG_REDUCED_TRANSPARENCY,
  BTN_LEFT,
  BTN_MIDDLE,
  BTN_RIGHT,
  BTN_X1,
  BTN_X2,
  Canvas2DRenderer,
  HemoUiHost,
  CMD_HTTP_REQUEST,
  CMD_REGISTER_IMAGE_RGBA,
  CMD_REGISTER_IMAGE_URI,
  CMD_RELEASE_IMAGE,
  CMD_SET_CURSOR,
  CMD_SET_IME_AREA,
  CMD_SET_TIMER,
  CURSOR_NOT_ALLOWED,
  CURSOR_POINTER,
  CURSOR_TEXT,
  DomA11yMirror,
  EV_FRAME_TICK,
  EV_IME_COMMIT,
  EV_IME_PREEDIT,
  EV_KEY_DOWN,
  EV_POINTER_DOWN,
  EV_POINTER_MOVE,
  EV_POINTER_UP,
  EV_SCROLL,
  KEY_BACKSPACE,
  KEY_CHARACTER,
  KEY_DELETE,
  KEY_END,
  KEY_ENTER,
  KEY_ESCAPE,
  KEY_HOME,
  KEY_LEFT,
  KEY_RIGHT,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DIM,
  MAX_BACKDROP_BLUR,
  MAX_PATH_CMDS_PER_OP,
  MAX_PATH_CMDS_TOTAL,
  NODE_NONE_INDEX,
  OP_BACKDROP_BLUR,
  OP_DRAW_IMAGE,
  OP_DRAW_PATH,
  OP_DRAW_TEXT,
  OP_FILL_GRADIENT_RECT,
  OP_FILL_RECT,
  OP_POP_CLIP,
  OP_PUSH_CLIP,
  OP_STROKE_RECT,
  OP_TOP_HIGHLIGHT,
  PATH_ARC,
  PATH_CLOSE,
  PATH_CUBIC_TO,
  PATH_LINE_TO,
  PATH_MOVE_TO,
  PATH_QUAD_TO,
  PROTOCOL_MAGIC,
  PROTOCOL_VERSION,
  WebGPURenderer,
  createRenderer,
  decodeFramePacket,
  encodeEventBatch,
  mapDomButtonToWire,
  mapDomKeyToWire,
} from "../index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..", "..", "..");
const wasmPath = path.join(repoRoot, "examples", "web_demo", "dist", "web_demo.wasm");

function createMockElement(tagName, ownerDocument) {
  const attrs = new Map();
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    ownerDocument,
    parentNode: null,
    children,
    style: {},
    textContent: "",
    value: "",
    disabled: false,
    width: 0,
    height: 0,
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = el;
      children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = children.indexOf(ref);
      child.parentNode = el;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) {
        children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    focus() {
      ownerDocument.activeElement = el;
    },
    getContext(kind) {
      if (kind !== "2d") return null;
      return {
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        roundRect() {},
        moveTo() {},
        arcTo() {},
        closePath() {},
        clip() {},
        fill() {},
        stroke() {},
        fillText() {},
        measureText(s) {
          return { width: s.length * 8.25 };
        },
      };
    },
  };
  return el;
}

function createMockDocument() {
  const doc = {
    activeElement: null,
    createElement(tag) {
      return createMockElement(tag, doc);
    },
  };
  return doc;
}

function findNodeRect(packet, role, nameSubstring) {
  for (const d of packet.a11yDeltas) {
    if (d.node && d.node.role === role && d.node.name.includes(nameSubstring)) {
      return d.node.bounds;
    }
  }
  return null;
}

function clickAt(host, rect, button = BTN_LEFT) {
  const x = rect.x + rect.w * 0.5;
  const y = rect.y + rect.h * 0.5;
  host.enqueueEvent({ type: EV_POINTER_MOVE, x, y });
  host.enqueueEvent({ type: EV_POINTER_DOWN, x, y, button, clickCount: 1 });
  host.enqueueEvent({ type: EV_POINTER_UP, x, y, button });
  return host.stepNow();
}

test("DOM button/key mappings and wire decoder error boundaries", () => {
  assert.equal(mapDomButtonToWire(0), BTN_LEFT);
  assert.equal(mapDomButtonToWire(1), BTN_MIDDLE);
  assert.equal(mapDomButtonToWire(2), BTN_RIGHT);
  assert.equal(mapDomButtonToWire(3), BTN_X1);
  assert.equal(mapDomButtonToWire(4), BTN_X2);

  assert.deepEqual(mapDomKeyToWire("Enter"), { kind: KEY_ENTER, ch: 0 });
  assert.deepEqual(mapDomKeyToWire("Escape"), { kind: KEY_ESCAPE, ch: 0 });
  assert.deepEqual(mapDomKeyToWire("あ"), { kind: KEY_CHARACTER, ch: 0x3042 });
  assert.equal(mapDomKeyToWire("Shift"), null);

  assert.throws(() => decodeFramePacket(new Uint8Array([1, 2, 3])), /truncated/i);
  const badMagic = new Uint8Array(44);
  assert.throws(() => decodeFramePacket(badMagic), /magic/i);
});

test("createRenderer falls back cleanly to Canvas2D when WebGPU is unavailable", async () => {
  const doc = createMockDocument();
  const container = doc.createElement("div");
  const { renderer } = await createRenderer(container, { backend: "webgpu", document: doc });
  assert.equal(renderer.backendName, "canvas2d");
  renderer.destroy();
});

test("live web_demo.wasm E2E: multi-button mouse, IME, shortcuts, modal a11y, 2D scroll, and adversarial ABI", async () => {
  assert.equal(fs.existsSync(wasmPath), true, `Expected compiled Wasm binary at ${wasmPath}`);
  const wasmBytes = fs.readFileSync(wasmPath);

  const doc = createMockDocument();
  const container = doc.createElement("div");
  const a11y = new DomA11yMirror(container, { document: doc, appLabel: "E2E Demo" });

  let measureCalls = 0;
  const mockRenderer = {
    backendName: "canvas2d",
    resize() {},
    measureText(text, fontSize) {
      measureCalls++;
      return { w: text.length * fontSize * 0.58, h: fontSize * 1.4 };
    },
    render() {},
    destroy() {},
  };

  const host = await HemoUiHost.fromSource(wasmBytes, {
    width: 960,
    height: 640,
    dpr: 2,
    renderer: mockRenderer,
    a11y,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });

  try {
    // 1. First frame: invokes env.hemoui_measure_text import + full DOM a11y mount
    const f1 = host.stepNow();
    assert.ok(f1);
    assert.equal(f1.header.fullA11yReset, true);
    assert.ok(measureCalls > 0, "Expected Wasm to call env.hemoui_measure_text import");
    assert.ok(f1.renderOps.length > 0);
    assert.ok(a11y.nodes.size >= 8);

    const countBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Count");
    const fetchBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Fetch API");
    const disabledBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Disabled");
    const textInput = findNodeRect(f1, A11Y_ROLE_TEXT_INPUT, "Type text");
    assert.ok(countBtn && fetchBtn && disabledBtn && textInput);

    // 2. Hover disabled button -> NotAllowed cursor; hover Count button -> Pointer cursor + hover border
    host.enqueueEvent({
      type: EV_POINTER_MOVE,
      x: disabledBtn.x + 10,
      y: disabledBtn.y + 10,
    });
    const fHoverDis = host.stepNow();
    assert.ok(fHoverDis.cmds.some((c) => c.tag === CMD_SET_CURSOR && c.cursor === CURSOR_NOT_ALLOWED));

    host.enqueueEvent({
      type: EV_POINTER_MOVE,
      x: countBtn.x + 10,
      y: countBtn.y + 10,
    });
    const fHoverBtn = host.stepNow();
    assert.ok(fHoverBtn.cmds.some((c) => c.tag === CMD_SET_CURSOR && c.cursor === CURSOR_POINTER));
    assert.equal(fHoverBtn.header.needsRedraw, true);
    let fHoverSettled = fHoverBtn;
    for (let i = 0; i < 20 && fHoverSettled.header.needsRedraw; i++) {
      host.enqueueEvent({ type: EV_FRAME_TICK, dtMs: 32 });
      fHoverSettled = host.stepNow();
    }
    assert.ok(fHoverSettled.renderOps.some((op) => op.tag === OP_STROKE_RECT && op.width === 2));

    // 3. Left, Right, Middle clicks update state immediately in the same frame
    const fLeft = clickAt(host, countBtn, BTN_LEFT);
    assert.ok(fLeft.renderStrings.some((s) => s.includes("Count: 1  Right: 0  Middle: 0")));

    const fRight = clickAt(host, countBtn, BTN_RIGHT);
    assert.ok(fRight.renderStrings.some((s) => s.includes("Count: 0  Right: 1  Middle: 0")));

    const fMid = clickAt(host, countBtn, BTN_MIDDLE);
    assert.ok(fMid.renderStrings.some((s) => s.includes("Count: 0  Right: 1  Middle: 1")));

    // 4. Focus TextInput -> SetImeArea emitted -> typing 'm' does NOT open modal -> IME commit -> Enter -> Ctrl+S
    const fFocusInp = clickAt(host, textInput, BTN_LEFT);
    assert.ok(fFocusInp.cmds.some((c) => c.tag === CMD_SET_CURSOR && c.cursor === CURSOR_TEXT));
    assert.ok(fFocusInp.cmds.some((c) => c.tag === CMD_SET_IME_AREA));

    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_CHARACTER, ch: "m".codePointAt(0) });
    host.enqueueEvent({ type: EV_IME_PREEDIT, text: "にほん", cursorByte: 9 });
    const fPreedit = host.stepNow();
    assert.equal(fPreedit.header.imeActive, true);
    assert.ok(fPreedit.renderStrings.some((s) => s.includes("mにほん")));

    host.enqueueEvent({ type: EV_IME_COMMIT, text: "日本" });
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_ENTER, ch: 0 });
    host.enqueueEvent({
      type: EV_KEY_DOWN,
      keyKind: KEY_CHARACTER,
      ch: "s".codePointAt(0),
      mods: { ctrl: true },
    });
    const fTyped = host.stepNow();
    assert.equal(fTyped.header.imeActive, false);
    assert.ok(fTyped.renderStrings.some((s) => s.includes("Submitted: m日本")));
    assert.ok(fTyped.renderStrings.some((s) => s.includes("Saves: 1")));

    // Verify DOM a11y mirror updated the <input> element's value cleanly via A11yDelta!
    let mirroredInputVal = null;
    for (const entry of a11y.nodes.values()) {
      if (entry.role === A11Y_ROLE_TEXT_INPUT) {
        mirroredInputVal = entry.el.value;
      }
    }
    assert.equal(mirroredInputVal, "m日本");

    // 5. Open Modal Dialog via button -> role=dialog appears in DOM a11y mirror -> Escape dismisses & removes it
    const modalBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Open Dialog");
    assert.ok(modalBtn);
    clickAt(host, modalBtn, BTN_LEFT);
    let hasDialog = false;
    for (const entry of a11y.nodes.values()) {
      if (entry.role === A11Y_ROLE_DIALOG) {
        hasDialog = entry.el.getAttribute("role") === "dialog" && entry.el.getAttribute("aria-modal") === "true";
      }
    }
    assert.equal(hasDialog, true, "Expected role=dialog aria-modal=true in DOM a11y mirror");

    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_ESCAPE, ch: 0 });
    host.stepNow();
    let dialogStillPresent = false;
    for (const entry of a11y.nodes.values()) {
      if (entry.role === A11Y_ROLE_DIALOG) dialogStillPresent = true;
    }
    assert.equal(dialogStillPresent, false, "Expected dialog removed from DOM a11y mirror after Escape");

    // 6. 2D ScrollView shifts row draw coordinates on wheel dx + dy
    const row1Before = f1.renderOps.find(
      (op) => op.tag === OP_DRAW_TEXT && f1.renderStrings[op.textIndex]?.startsWith("Retained row 1"),
    );
    assert.ok(row1Before);
    host.enqueueEvent({
      type: EV_SCROLL,
      x: row1Before.rect.x + 20,
      y: row1Before.rect.y + 10,
      dx: 35,
      dy: 60,
    });
    const fScrolled = host.stepNow();
    const row1After = fScrolled.renderOps.find(
      (op) => op.tag === OP_DRAW_TEXT && fScrolled.renderStrings[op.textIndex]?.startsWith("Retained row 1"),
    );
    assert.ok(row1After);
    assert.ok(row1After.rect.x < row1Before.rect.x, "Expected horizontal scroll shift");
    assert.ok(row1After.rect.y < row1Before.rect.y, "Expected vertical scroll shift");

    // 7. Adversarial ABI boundary checks directly on live Wasm exports (zero traps!)
    const badPtr = host.exports.blood_alloc(4, 16) >>> 0;
    new Uint8Array(host.memory.buffer).set([0xde, 0xad, 0xbe, 0xef], badPtr);
    const badRc = host.exports.ui_push_events(host.handle, badPtr, 4);
    assert.ok(badRc < 0, `Expected negative wire error code, got ${badRc}`);
    host.exports.blood_free(badPtr, 4);

    assert.equal(host.exports.ui_push_events(0n, 0, 0), -1);
    assert.equal(host.exports.ui_step(999999999n) >>> 0, 0);
    assert.equal(host.exports.ui_drop(999999999n) >>> 0, 0);
  } finally {
    host.destroy();
  }
});

test("non-blocking fetch & timer bridge handles 200 JSON, 503 HTML, binary octet-stream, and network failures", async () => {
  const wasmBytes = fs.readFileSync(wasmPath);
  const fetchScenarios = [
    async () => ({
      status: 200,
      arrayBuffer: async () => new TextEncoder().encode('{"ok":true,"mode":"wasm"}').buffer,
    }),
    async () => ({
      status: 503,
      arrayBuffer: async () => new TextEncoder().encode("<html>Service Unavailable</html>").buffer,
    }),
    async () => ({
      status: 200,
      arrayBuffer: async () => new Uint8Array([0xff, 0xfe, 0x4f, 0x4b]).buffer,
    }),
    async () => {
      throw new TypeError("Failed to fetch");
    },
  ];
  let fetchIndex = 0;
  let scheduledTimers = [];

  const host = await HemoUiHost.fromSource(wasmBytes, {
    width: 960,
    height: 640,
    dpr: 1,
    fetch: (url, opts) => {
      assert.equal(url, "/api/status");
      assert.equal(opts.method, "GET");
      const fn = fetchScenarios[fetchIndex++];
      return fn();
    },
    setTimeout: (fn, ms) => {
      const id = scheduledTimers.length + 1;
      scheduledTimers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const item = scheduledTimers.find((t) => t.id === id);
      if (item) item.cleared = true;
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });

  try {
    const f1 = host.stepNow();
    const fetchBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Fetch API");
    const timerBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Timer 250ms");
    assert.ok(fetchBtn && timerBtn);

    // Trigger all 4 HTTP scenarios asynchronously (never blocking Wasm!)
    const expectedSubstrings = [
      'HTTP 200 — {"ok":true,"mode":"wasm"}',
      "HTTP 503 — <html>Service Unavailable</html>",
      "HTTP 200 — ",
      "Network error: Failed to fetch",
    ];
    for (const expected of expectedSubstrings) {
      const fClicked = clickAt(host, fetchBtn, BTN_LEFT);
      assert.ok(fClicked.cmds.some((c) => c.tag === CMD_HTTP_REQUEST && c.url === "/api/status"));
      // Flush microtask queue so async fetch resolves and enqueues EV_HTTP_RESPONSE
      await new Promise((r) => setImmediate(r));
      const fDone = host.stepNow();
      assert.ok(
        fDone.renderStrings.some((s) => s.includes(expected)),
        `Expected '${expected}' in ${JSON.stringify(fDone.renderStrings)}`,
      );
    }

    // Trigger non-blocking timer
    const fTimerClick = clickAt(host, timerBtn, BTN_LEFT);
    assert.ok(fTimerClick.cmds.some((c) => c.tag === CMD_SET_TIMER && c.delayMs === 250));
    assert.equal(scheduledTimers.length, 1);
    scheduledTimers[0].fn();
    const fAfterTimer = host.stepNow();
    assert.ok(fAfterTimer.renderStrings.some((s) => s.includes("Timers: 1")));
  } finally {
    host.destroy();
  }
});

test("trap safety discards poisoned Wasm instance, re-instantiates fresh, and resyncs DOM a11y mirror", async () => {
  const wasmBytes = fs.readFileSync(wasmPath);
  const doc = createMockDocument();
  const container = doc.createElement("div");
  const a11y = new DomA11yMirror(container, { document: doc });

  let recoveryEvents = 0;
  const host = await HemoUiHost.fromSource(wasmBytes, {
    width: 800,
    height: 600,
    dpr: 1,
    a11y,
    onTrapRecovery: () => {
      recoveryEvents++;
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });

  try {
    const f1 = host.stepNow();
    const oldInstance = host.instance;
    const countBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Count");
    clickAt(host, countBtn, BTN_LEFT);
    assert.ok(host.lastFrame.renderStrings.some((s) => s.includes("Count: 1")));

    // Trigger an actual Wasm assertion trap inside the live module
    const result = await host.callTrappableForTest((exports) => {
      exports.ui_trigger_trap_for_test(0x54524150);
    });

    assert.equal(result.trapped, true, "Expected real WebAssembly trap");
    assert.equal(result.recovered, true, "Expected automatic fresh re-instantiation");
    assert.equal(recoveryEvents, 1);
    assert.equal(host.recoveryCount, 1);
    assert.notEqual(host.instance, oldInstance, "Poisoned instance MUST be discarded and replaced");
    assert.equal(host.poisoned, false);
    assert.equal(result.frame.header.fullA11yReset, true, "Expected full A11y DOM resync after recovery");
    assert.ok(result.frame.renderStrings.some((s) => s.includes("Count: 0")));

    // Recovered instance handles fresh clicks cleanly
    const recoveredBtn = findNodeRect(result.frame, A11Y_ROLE_BUTTON, "Count");
    const fAfter = clickAt(host, recoveredBtn, BTN_LEFT);
    assert.ok(fAfter.renderStrings.some((s) => s.includes("Count: 1")));
  } finally {
    host.destroy();
  }
});

test("typography hierarchy, live Light/Dark theme hot-swap, row selection, and Tokens tab", async () => {
  const wasmBytes = fs.readFileSync(wasmPath);
  const host = await HemoUiHost.fromSource(wasmBytes, {
    width: 1180,
    height: 700,
    dpr: 1,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });

  try {
    const f1 = host.stepNow();
    const headingOp = f1.renderOps.find(
      (op) => op.tag === OP_DRAW_TEXT && f1.renderStrings[op.textIndex] === "HemoUI Workbench",
    );
    const monoOp = f1.renderOps.find(
      (op) => op.tag === OP_DRAW_TEXT && f1.renderStrings[op.textIndex]?.startsWith("Count: 0"),
    );
    assert.ok(headingOp && monoOp);
    assert.equal(headingOp.fontSize, 20);
    assert.equal(headingOp.fontWeight, 700);
    assert.equal(headingOp.mono, false);
    assert.equal(monoOp.mono, true);

    // Click row 3 to select it and verify Inspector reflects Row #3
    const row3Btn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Retained row 3");
    assert.ok(row3Btn);
    const fSel = clickAt(host, row3Btn, BTN_LEFT);
    assert.ok(fSel.renderStrings.some((s) => s.includes("Retained row #3")));

    // Toggle Light mode in-place via StyleSheet.update with smooth TransitionSpec animation
    const lightBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Light mode");
    assert.ok(lightBtn);
    const fLight = clickAt(host, lightBtn, BTN_LEFT);
    assert.ok(fLight.renderStrings.some((s) => s === "Dark mode"));
    assert.equal(fLight.header.needsRedraw, true, "Expected animated theme swap to request redraw");

    let curFrame = fLight;
    const seenBgR = [];
    for (let step = 0; step < 40 && curFrame.header.needsRedraw; step++) {
      const bgOp = curFrame.renderOps.find((op) => op.tag === OP_FILL_RECT && op.rect && op.rect.w >= 1180);
      if (bgOp) seenBgR.push(bgOp.color.r);
      host.enqueueEvent({ type: EV_FRAME_TICK, dtMs: 32 });
      curFrame = host.stepNow();
    }
    const finalBgOp = curFrame.renderOps.find((op) => op.tag === OP_FILL_RECT && op.rect && op.rect.w >= 1180);
    assert.ok(finalBgOp, "Expected final canvas background FillRect");
    seenBgR.push(finalBgOp.color.r);
    assert.equal(curFrame.header.needsRedraw, false, "Expected needsRedraw to clear once theme transition settles");
    assert.ok(seenBgR.some((r) => r > 11 && r < 230), `Expected intermediate animated theme frame(s), saw r=${JSON.stringify(seenBgR)}`);
    assert.ok(finalBgOp.color.r > 230, `Expected light canvas background after theme swap settled, got r=${finalBgOp.color.r}`);

    // Switch to Tokens tab and verify active palette + typography scale
    const tokensBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Tokens");
    assert.ok(tokensBtn);
    const fTokens = clickAt(host, tokensBtn, BTN_LEFT);
    assert.ok(fTokens.renderStrings.some((s) => s.includes("Typography Scale")));
    assert.ok(fTokens.renderStrings.some((s) => s.includes("Active Palette (Light)")));
  } finally {
    host.destroy();
  }
});

function createRawFrameBuilder() {
  const parts = [];
  const u8 = (v) => parts.push(Uint8Array.of(v & 0xff));
  const u16 = (v) => {
    const b = new ArrayBuffer(2);
    new DataView(b).setUint16(0, v, true);
    parts.push(new Uint8Array(b));
  };
  const u32 = (v) => {
    const b = new ArrayBuffer(4);
    new DataView(b).setUint32(0, v >>> 0, true);
    parts.push(new Uint8Array(b));
  };
  const u64 = (v) => {
    const b = new ArrayBuffer(8);
    new DataView(b).setBigUint64(0, BigInt(v), true);
    parts.push(new Uint8Array(b));
  };
  const f32 = (v) => {
    const b = new ArrayBuffer(4);
    new DataView(b).setFloat32(0, v, true);
    parts.push(new Uint8Array(b));
  };
  const f32Bits = (bits) => u32(bits);
  const rect = (x, y, w, h) => { f32(x); f32(y); f32(w); f32(h); };
  const color = (r, g, b, a) => { u8(r); u8(g); u8(b); u8(a); };
  const str = (s) => {
    const enc = new TextEncoder().encode(s);
    u32(enc.length);
    parts.push(enc);
  };
  const bytes = (arr) => parts.push(arr instanceof Uint8Array ? arr : new Uint8Array(arr));
  const header = () => {
    u32(PROTOCOL_MAGIC);
    u16(PROTOCOL_VERSION);
    u16(0);
    u64(1);
    u64(1);
    u32(1);
    u32(NODE_NONE_INDEX);
    u32(0);
    f32(800);
    f32(600);
    u32(0); // render strings
  };
  const finish = () => {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  return { u8, u16, u32, u64, f32, f32Bits, rect, color, str, bytes, header, finish };
}

test("JS decodeFramePacket decodes DrawPath/DrawImage/ImageCmds and rejects invalid or overflowing payloads", () => {
  // Valid roundtrip with all 6 PathCmds, DrawImage, RegisterImageUri, RegisterImageRgba, ReleaseImage
  {
    const b = createRawFrameBuilder();
    b.header();
    b.u32(2); // 2 render ops
    // Op 0: DrawPath
    b.u8(OP_DRAW_PATH);
    b.rect(4, 8, 24, 24);
    b.f32(24);
    b.f32(24);
    b.color(10, 20, 30, 255);
    b.color(200, 210, 220, 255);
    b.f32(2);
    b.u8(1); // evenodd
    b.u32(6);
    b.u8(PATH_MOVE_TO); b.f32(1); b.f32(2);
    b.u8(PATH_LINE_TO); b.f32(10); b.f32(2);
    b.u8(PATH_QUAD_TO); b.f32(14); b.f32(2); b.f32(14); b.f32(6);
    b.u8(PATH_CUBIC_TO); b.f32(14); b.f32(10); b.f32(10); b.f32(14); b.f32(6); b.f32(14);
    b.u8(PATH_ARC); b.f32(12); b.f32(12); b.f32(4); b.f32(0); b.f32(3.14); b.u8(1);
    b.u8(PATH_CLOSE);
    // Op 1: DrawImage
    b.u8(OP_DRAW_IMAGE);
    b.rect(40, 10, 32, 32);
    b.u32(7);
    b.f32(6);
    b.f32(0.75);

    b.u32(0); // a11y strings
    b.u32(0); // a11y deltas
    b.u32(3); // 3 host cmds
    b.u8(CMD_REGISTER_IMAGE_URI); b.u32(1); b.str("https://example.invalid/icon.svg");
    b.u8(CMD_REGISTER_IMAGE_RGBA); b.u32(2); b.u32(2); b.u32(1); b.u32(8); b.bytes([1, 2, 3, 255, 4, 5, 6, 128]);
    b.u8(CMD_RELEASE_IMAGE); b.u32(1);

    const pkt = decodeFramePacket(b.finish());
    assert.equal(pkt.renderOps.length, 2);
    assert.equal(pkt.renderOps[0].tag, OP_DRAW_PATH);
    assert.equal(pkt.renderOps[0].cmds.length, 6);
    assert.equal(pkt.renderOps[0].cmds[4].tag, PATH_ARC);
    assert.equal(pkt.renderOps[0].cmds[4].ccw, true);
    assert.equal(pkt.renderOps[1].tag, OP_DRAW_IMAGE);
    assert.equal(pkt.renderOps[1].opacity, 0.75);
    assert.equal(pkt.cmds.length, 3);
    assert.equal(pkt.cmds[0].uri, "https://example.invalid/icon.svg");
    assert.deepEqual(Array.from(pkt.cmds[1].pixels), [1, 2, 3, 255, 4, 5, 6, 128]);
    assert.equal(pkt.cmds[2].tag, CMD_RELEASE_IMAGE);
  }

  // Rejection cases
  const expectThrow = (buildFn, pattern, label) => {
    const b = createRawFrameBuilder();
    b.header();
    buildFn(b);
    assert.throws(() => decodeFramePacket(b.finish()), pattern, label);
  };

  expectThrow((b) => {
    b.u32(1); b.u8(OP_DRAW_PATH); b.rect(0, 0, 10, 10); b.f32(0); b.f32(24);
    b.color(0, 0, 0, 0); b.color(0, 0, 0, 0); b.f32(1); b.u8(0); b.u32(0);
    b.u32(0); b.u32(0); b.u32(0);
  }, RangeError, "DrawPath viewW <= 0");

  expectThrow((b) => {
    b.u32(1); b.u8(OP_DRAW_PATH); b.rect(0, 0, 10, 10); b.f32(24); b.f32(24);
    b.color(0, 0, 0, 0); b.color(0, 0, 0, 0); b.f32(1); b.u8(0); b.u32(1);
    b.u8(PATH_ARC); b.f32(5); b.f32(5); b.f32(-1); b.f32(0); b.f32(1); b.u8(0);
    b.u32(0); b.u32(0); b.u32(0);
  }, RangeError, "Arc negative radius");

  expectThrow((b) => {
    b.u32(1); b.u8(OP_DRAW_PATH); b.rect(0, 0, 10, 10); b.f32(24); b.f32(24);
    b.color(0, 0, 0, 0); b.color(0, 0, 0, 0); b.f32(1); b.u8(0); b.u32(MAX_PATH_CMDS_PER_OP + 1);
    b.u32(0); b.u32(0); b.u32(0);
  }, RangeError, "DrawPath cmdCount > MAX_PATH_CMDS_PER_OP");

  expectThrow((b) => {
    b.u32(1); b.u8(OP_DRAW_PATH); b.rect(0, 0, 10, 10); b.f32(24); b.f32(24);
    b.color(0, 0, 0, 0); b.color(0, 0, 0, 0); b.f32(1); b.u8(0); b.u32(1);
    b.u8(99);
    b.u32(0); b.u32(0); b.u32(0);
  }, /path cmd tag/i, "Unknown PathCmd tag");

  expectThrow((b) => {
    const ops = Math.floor(MAX_PATH_CMDS_TOTAL / MAX_PATH_CMDS_PER_OP) + 1;
    b.u32(ops);
    for (let o = 0; o < ops; o++) {
      b.u8(OP_DRAW_PATH); b.rect(0, 0, 10, 10); b.f32(24); b.f32(24);
      b.color(0, 0, 0, 0); b.color(0, 0, 0, 0); b.f32(1); b.u8(0);
      const n = o < ops - 1 ? MAX_PATH_CMDS_PER_OP : 1;
      b.u32(n);
      for (let j = 0; j < n; j++) b.u8(PATH_CLOSE);
    }
    b.u32(0); b.u32(0); b.u32(0);
  }, RangeError, "Cumulative PathCmds > MAX_PATH_CMDS_TOTAL");

  expectThrow((b) => {
    b.u32(1); b.u8(OP_DRAW_IMAGE); b.rect(0, 0, 10, 10); b.u32(0); b.f32(0); b.f32(1.25);
    b.u32(0); b.u32(0); b.u32(0);
  }, RangeError, "DrawImage opacity > 1");

  expectThrow((b) => {
    b.u32(1); b.u8(OP_DRAW_IMAGE); b.rect(0, 0, 10, 10); b.u32(0); b.f32(0); b.f32Bits(0x7fc00000);
    b.u32(0); b.u32(0); b.u32(0);
  }, RangeError, "DrawImage opacity NaN");

  expectThrow((b) => {
    b.u32(0); b.u32(0); b.u32(0);
    b.u32(1); b.u8(CMD_REGISTER_IMAGE_RGBA); b.u32(0); b.u32(0); b.u32(4); b.u32(0);
  }, RangeError, "RegisterImageRgba width == 0");

  expectThrow((b) => {
    b.u32(0); b.u32(0); b.u32(0);
    b.u32(1); b.u8(CMD_REGISTER_IMAGE_RGBA); b.u32(0); b.u32(MAX_IMAGE_DIM + 1); b.u32(1); b.u32(4);
  }, RangeError, "RegisterImageRgba width > MAX_IMAGE_DIM");

  expectThrow((b) => {
    b.u32(0); b.u32(0); b.u32(0);
    b.u32(1); b.u8(CMD_REGISTER_IMAGE_RGBA); b.u32(0); b.u32(2048); b.u32(2048); b.u32(MAX_IMAGE_BYTES + 4);
  }, RangeError, "RegisterImageRgba pixelLen > MAX_IMAGE_BYTES");

  expectThrow((b) => {
    b.u32(0); b.u32(0); b.u32(0);
    b.u32(1); b.u8(CMD_REGISTER_IMAGE_RGBA); b.u32(0); b.u32(2); b.u32(2); b.u32(12);
  }, RangeError, "RegisterImageRgba pixelLen != width * height * 4");
});

function createSpy2DContext() {
  const calls = [];
  let saveDepth = 0;
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    font: "",
    textBaseline: "",
    textAlign: "",
    get saveDepth() { return saveDepth; },
    calls,
    setTransform(...args) { calls.push(["setTransform", ...args]); },
    clearRect(...args) { calls.push(["clearRect", ...args]); },
    save() { saveDepth++; calls.push(["save"]); },
    restore() { saveDepth--; calls.push(["restore"]); },
    beginPath() { calls.push(["beginPath"]); },
    rect(...args) { calls.push(["rect", ...args]); },
    roundRect(...args) { calls.push(["roundRect", ...args]); },
    moveTo(...args) { calls.push(["moveTo", ...args]); },
    lineTo(...args) { calls.push(["lineTo", ...args]); },
    quadraticCurveTo(...args) { calls.push(["quadraticCurveTo", ...args]); },
    bezierCurveTo(...args) { calls.push(["bezierCurveTo", ...args]); },
    arc(...args) { calls.push(["arc", ...args]); },
    arcTo(...args) { calls.push(["arcTo", ...args]); },
    closePath() { calls.push(["closePath"]); },
    translate(...args) { calls.push(["translate", ...args]); },
    scale(...args) { calls.push(["scale", ...args]); },
    clip() { calls.push(["clip"]); },
    fill(rule) { calls.push(["fill", rule ?? "nonzero", ctx.fillStyle]); },
    stroke() { calls.push(["stroke", ctx.lineCap, ctx.lineJoin, ctx.lineWidth, ctx.strokeStyle]); },
    fillRect(...args) { calls.push(["fillRect", ...args, ctx.fillStyle, ctx.globalAlpha]); },
    drawImage(...args) { calls.push(["drawImage", ...args, ctx.globalAlpha]); },
    fillText(...args) { calls.push(["fillText", ...args]); },
    measureText(s) { return { width: s.length * 8 }; },
  };
  return ctx;
}

test("Canvas2DRenderer renders OP_DRAW_PATH and OP_DRAW_IMAGE with viewBox fit, DPR, clip, and fallback", () => {
  const ctx = createSpy2DContext();
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    ownerDocument: createMockDocument(),
    getContext() { return ctx; },
  };
  const renderer = new Canvas2DRenderer(canvas);
  renderer.resize(200, 120, 2);
  renderer.setImageRgba(1, 2, 2, new Uint8Array(16).fill(255));

  renderer.render({
    renderStrings: [],
    renderOps: [
      { tag: OP_PUSH_CLIP, rect: { x: 0, y: 0, w: 200, h: 120 } },
      {
        tag: OP_DRAW_PATH,
        rect: { x: 10, y: 20, w: 48, h: 24 },
        viewW: 24,
        viewH: 24,
        fillColor: { r: 255, g: 0, b: 0, a: 255 },
        strokeColor: { r: 0, g: 255, b: 0, a: 255 },
        strokeWidth: 2,
        fillEvenOdd: true,
        cmds: [
          { tag: PATH_MOVE_TO, x: 2, y: 2 },
          { tag: PATH_LINE_TO, x: 10, y: 2 },
          { tag: PATH_QUAD_TO, cx: 12, cy: 2, x: 12, y: 6 },
          { tag: PATH_CUBIC_TO, c1x: 12, c1y: 10, c2x: 8, c2y: 12, x: 4, y: 12 },
          { tag: PATH_ARC, cx: 12, cy: 12, r: 4, startAngle: 0, endAngle: Math.PI, ccw: false },
          { tag: PATH_CLOSE },
        ],
      },
      // Invalid viewBox should safely skip
      {
        tag: OP_DRAW_PATH,
        rect: { x: 0, y: 0, w: 20, h: 20 },
        viewW: 0,
        viewH: 24,
        fillColor: { r: 255, g: 255, b: 255, a: 255 },
        strokeColor: { r: 0, g: 0, b: 0, a: 0 },
        strokeWidth: 0,
        fillEvenOdd: false,
        cmds: [{ tag: PATH_MOVE_TO, x: 0, y: 0 }],
      },
      { tag: OP_DRAW_IMAGE, rect: { x: 70, y: 10, w: 32, h: 32 }, image: 1, radius: 6, opacity: 0.5 },
      { tag: OP_DRAW_IMAGE, rect: { x: 110, y: 10, w: 24, h: 24 }, image: 99, radius: 4, opacity: 1 },
      { tag: OP_DRAW_IMAGE, rect: { x: 140, y: 10, w: 24, h: 24 }, image: 1, radius: 0, opacity: Number.NaN },
      { tag: OP_POP_CLIP },
    ],
  });

  assert.equal(ctx.saveDepth, 0);
  assert.ok(ctx.calls.some((c) => c[0] === "setTransform" && c[1] === 2 && c[4] === 2));
  // Uniform scale = min(48/24, 24/24) = 1, centered ox = 10 + (48 - 24)*0.5 = 22, oy = 20
  assert.ok(ctx.calls.some((c) => c[0] === "translate" && c[1] === 22 && c[2] === 20));
  assert.ok(ctx.calls.some((c) => c[0] === "scale" && c[1] === 1 && c[2] === 1));
  assert.ok(ctx.calls.some((c) => c[0] === "quadraticCurveTo"));
  assert.ok(ctx.calls.some((c) => c[0] === "bezierCurveTo"));
  assert.ok(ctx.calls.some((c) => c[0] === "arc"));
  assert.ok(ctx.calls.some((c) => c[0] === "fill" && c[1] === "evenodd"));
  assert.ok(ctx.calls.some((c) => c[0] === "stroke" && c[1] === "round" && c[2] === "round" && c[3] === 2));
  assert.ok(ctx.calls.some((c) => c[0] === "drawImage" && c[2] === 70 && c[3] === 10 && c[6] === 0.5));
  assert.ok(ctx.calls.some((c) => c[0] === "fillRect" && c[1] === 110 && c[5] === "rgba(148, 163, 184, 0.16)"));
  renderer.destroy();
});

test("WebGPURenderer mock renders OP_FILL_RECT, OP_DRAW_PATH, OP_DRAW_IMAGE, and clip stack cleanly", () => {
  const prevUsage = globalThis.GPUBufferUsage;
  globalThis.GPUBufferUsage = { UNIFORM: 1, STORAGE: 2, COPY_DST: 4 };
  try {
    const doc = createMockDocument();
    const surfaceCanvas = doc.createElement("canvas");
    const textCanvas = doc.createElement("canvas");
    const textCtx = createSpy2DContext();
    textCanvas.getContext = () => textCtx;

    let submitted = 0;
    let draws = 0;
    const mockDevice = {
      createBuffer({ size }) {
        return { size, destroy() {} };
      },
      createBindGroup() {
        return {};
      },
      createCommandEncoder() {
        return {
          beginRenderPass() {
            return {
              setPipeline() {},
              setBindGroup() {},
              draw() { draws++; },
              end() {},
            };
          },
          finish() { return {}; },
        };
      },
      queue: {
        writeBuffer() {},
        submit() { submitted++; },
      },
      lost: null,
    };
    const mockGpuCtx = {
      getCurrentTexture() {
        return { createView() { return {}; } };
      },
    };
    const mockPipeline = { getBindGroupLayout() { return {}; } };
    const uniformBuf = mockDevice.createBuffer({ size: 16 });

    const gpu = new WebGPURenderer(
      surfaceCanvas,
      textCanvas,
      mockGpuCtx,
      mockDevice,
      "bgra8unorm",
      mockPipeline,
      uniformBuf,
    );
    gpu.resize(300, 200, 2);
    gpu.setImageRgba(5, 2, 2, new Uint8Array(16).fill(200));

    gpu.render({
      renderStrings: [],
      renderOps: [
        { tag: OP_FILL_RECT, rect: { x: 0, y: 0, w: 300, h: 200 }, color: { r: 20, g: 24, b: 32, a: 255 }, radius: 0 },
        { tag: OP_PUSH_CLIP, rect: { x: 10, y: 10, w: 120, h: 100 } },
        {
          tag: OP_DRAW_PATH,
          rect: { x: 16, y: 16, w: 24, h: 24 },
          viewW: 24,
          viewH: 24,
          fillColor: { r: 0, g: 0, b: 0, a: 0 },
          strokeColor: { r: 255, g: 255, b: 255, a: 255 },
          strokeWidth: 2,
          fillEvenOdd: false,
          cmds: [
            { tag: PATH_MOVE_TO, x: 4, y: 12 },
            { tag: PATH_LINE_TO, x: 20, y: 12 },
          ],
        },
        { tag: OP_DRAW_IMAGE, rect: { x: 48, y: 16, w: 24, h: 24 }, image: 5, radius: 4, opacity: 0.8 },
        { tag: OP_POP_CLIP },
      ],
    });

    assert.equal(textCtx.saveDepth, 0);
    assert.equal(submitted, 1);
    assert.equal(draws, 1);
    assert.ok(textCtx.calls.some((c) => c[0] === "stroke"));
    assert.ok(textCtx.calls.some((c) => c[0] === "drawImage" && c[2] === 48 && c[6] === 0.8));
    assert.equal(gpu.exportImages().has(5), true);
    gpu.destroy();
  } finally {
    if (prevUsage === undefined) delete globalThis.GPUBufferUsage;
    else globalThis.GPUBufferUsage = prevUsage;
  }
});

test("HemoUiHost image lifecycle: async URI race, CMD_RELEASE_IMAGE abort/close, resp.ok check, and fallbackToCanvas2D", async () => {
  const doc = createMockDocument();
  const container = doc.createElement("div");
  const surfaceCanvas = doc.createElement("canvas");
  const textCanvas = doc.createElement("canvas");
  container.appendChild(surfaceCanvas);
  container.appendChild(textCanvas);

  const resolvers = [];
  const signals = [];
  const closeCounts = new Map();
  const makeBitmap = (name) => ({
    name,
    close() {
      closeCounts.set(name, (closeCounts.get(name) ?? 0) + 1);
    },
  });

  const host = new HemoUiHost(null, {
    container,
    surfaceCanvas,
    renderer: new Canvas2DRenderer(surfaceCanvas, { document: doc }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    loadImage: (uri, { signal }) => {
      signals.push({ uri, signal });
      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    },
  });

  // Two rapid URI registrations for the same imageId=1 -> first starts, second supersedes it,
  // first resolves late and MUST be discarded + closed
  host._executeHostCmds([
    { tag: CMD_REGISTER_IMAGE_URI, image: 1, uri: "https://example.invalid/old.png" },
  ]);
  await new Promise((r) => setImmediate(r));
  host._executeHostCmds([
    { tag: CMD_REGISTER_IMAGE_URI, image: 1, uri: "https://example.invalid/new.png" },
  ]);
  await new Promise((r) => setImmediate(r));
  assert.equal(signals.length, 2);
  assert.equal(signals[0].signal.aborted, true, "Superseded image fetch MUST be aborted");
  assert.equal(signals[1].signal.aborted, false);

  const oldBmp = makeBitmap("old");
  const newBmp = makeBitmap("new");
  resolvers[0](oldBmp);
  await new Promise((r) => setImmediate(r));
  assert.equal(closeCounts.get("old"), 1, "Stale ImageBitmap MUST be closed immediately");
  assert.equal(host.renderer.images.has(1), false);

  resolvers[1](newBmp);
  await new Promise((r) => setImmediate(r));
  assert.equal(closeCounts.get("new") ?? 0, 0);
  assert.equal(host.renderer.images.get(1)?.drawable, newBmp);

  // CMD_RELEASE_IMAGE closes owned ImageBitmap and removes from renderer
  host._executeHostCmds([{ tag: CMD_RELEASE_IMAGE, image: 1 }]);
  assert.equal(closeCounts.get("new"), 1);
  assert.equal(host.renderer.images.has(1), false);

  // resp.ok === false MUST reject before createImageBitmap
  let createBitmapCalled = false;
  const prevCib = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => {
    createBitmapCalled = true;
    return makeBitmap("should_not_exist");
  };
  const hostFetch = new HemoUiHost(null, {
    renderer: new Canvas2DRenderer(surfaceCanvas, { document: doc }),
    fetch: async () => ({ ok: false, status: 404, blob: async () => ({}) }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  try {
    hostFetch._executeHostCmds([{ tag: CMD_REGISTER_IMAGE_URI, image: 2, uri: "https://example.invalid/404.png" }]);
    await new Promise((r) => setImmediate(r));
    assert.equal(createBitmapCalled, false);
  } finally {
    if (prevCib === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = prevCib;
    hostFetch.destroy();
  }

  // fallbackToCanvas2D preserves cached images across WebGPU -> Canvas2D transition without closing bitmaps
  const cachedBmp = makeBitmap("cached");
  const mockGpuRenderer = {
    backendName: "webgpu",
    textCanvas,
    images: new Map([[9, { drawable: cachedBmp }]]),
    destroyed: false,
    exportImages() {
      assert.equal(this.destroyed, false, "exportImages MUST run BEFORE oldRenderer.destroy()");
      return new Map(this.images);
    },
    destroy() {
      this.destroyed = true;
      this.images.clear();
    },
  };
  host.renderer = mockGpuRenderer;
  host.lastFrame = {
    renderStrings: [],
    renderOps: [{ tag: OP_DRAW_IMAGE, rect: { x: 0, y: 0, w: 32, h: 32 }, image: 9, radius: 0, opacity: 1 }],
  };
  host.fallbackToCanvas2D();
  assert.equal(host.renderer.backendName, "canvas2d");
  assert.equal(mockGpuRenderer.destroyed, true);
  assert.equal(closeCounts.get("cached") ?? 0, 0, "fallbackToCanvas2D MUST NOT close cached ImageBitmaps");
  assert.equal(host.renderer.images.get(9)?.drawable, cachedBmp);

  host.destroy();
});

test("DomA11yMirror handles A11Y_ROLE_IMAGE for decorative and labeled nodes", () => {
  const doc = createMockDocument();
  const container = doc.createElement("div");
  const mirror = new DomA11yMirror(container, { document: doc });

  mirror.applyFrame({
    header: { fullA11yReset: true },
    a11yDeltas: [
      {
        tag: A11Y_UPSERT,
        node: {
          id: { index: 10, generation: 1 },
          parent: { index: NODE_NONE_INDEX, generation: 0 },
          role: A11Y_ROLE_IMAGE,
          focused: false,
          disabled: false,
          bounds: { x: 8, y: 12, w: 24, h: 24 },
          name: "",
          value: "",
        },
      },
    ],
  });

  const el = mirror.getNodeElement({ index: 10, generation: 1 });
  assert.ok(el);
  assert.equal(el.tagName, "SPAN");
  assert.equal(el.getAttribute("role"), "img");
  assert.equal(el.getAttribute("aria-hidden"), "true");
  assert.equal(el.getAttribute("aria-label"), null);
  assert.equal(el.textContent, "");

  mirror.applyFrame({
    header: { fullA11yReset: false },
    a11yDeltas: [
      {
        tag: A11Y_UPSERT,
        node: {
          id: { index: 10, generation: 1 },
          parent: { index: NODE_NONE_INDEX, generation: 0 },
          role: A11Y_ROLE_IMAGE,
          focused: false,
          disabled: false,
          bounds: { x: 8, y: 12, w: 24, h: 24 },
          name: "Brand emblem",
          value: "",
        },
      },
    ],
  });

  assert.equal(el.getAttribute("aria-hidden"), null);
  assert.equal(el.getAttribute("aria-label"), "Brand emblem");
  assert.equal(el.textContent, "");

  mirror.destroy();
});

test("live web_demo.wasm emits CMD_REGISTER_IMAGE_RGBA, OP_DRAW_PATH, OP_DRAW_IMAGE, renders via Canvas2DRenderer, and re-registers on trap recovery", async () => {
  const wasmBytes = fs.readFileSync(wasmPath);
  const doc = createMockDocument();
  const container = doc.createElement("div");
  const canvas = doc.createElement("canvas");
  const spyCtx = createSpy2DContext();
  canvas.getContext = (kind) => (kind === "2d" ? spyCtx : null);
  container.appendChild(canvas);

  const renderer = new Canvas2DRenderer(canvas, { document: doc });
  const a11y = new DomA11yMirror(container, { document: doc, appLabel: "Icon/Image E2E" });

  const host = await HemoUiHost.fromSource(wasmBytes, {
    width: 960,
    height: 640,
    dpr: 2,
    renderer,
    a11y,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });

  try {
    // 1. Frame 1 registers the 16x16 procedural RGBA8 badge and renders both DrawPath & DrawImage ops
    const f1 = host.stepNow();
    assert.ok(f1);
    const regCmd = f1.cmds.find((c) => c.tag === CMD_REGISTER_IMAGE_RGBA);
    assert.ok(regCmd, "Expected frame 1 to emit CMD_REGISTER_IMAGE_RGBA");
    assert.equal(regCmd.width, 16);
    assert.equal(regCmd.height, 16);
    assert.equal(regCmd.pixels.length, 16 * 16 * 4);
    assert.equal(renderer.images.has(regCmd.image), true, "Expected HemoUiHost to register RGBA image on renderer");

    const drawPaths = f1.renderOps.filter((op) => op.tag === OP_DRAW_PATH);
    const drawImages = f1.renderOps.filter((op) => op.tag === OP_DRAW_IMAGE);
    assert.ok(drawPaths.length >= 5, `Expected >= 5 OP_DRAW_PATH ops (header/search/status/inspector), got ${drawPaths.length}`);
    assert.ok(drawImages.length >= 2, `Expected >= 2 OP_DRAW_IMAGE ops (header/inspector), got ${drawImages.length}`);

    for (const op of [...drawPaths, ...drawImages]) {
      assert.ok(op.rect.w > 0 && op.rect.h > 0);
      assert.ok(op.rect.x >= 0 && op.rect.y >= 0);
      assert.ok(op.rect.x + op.rect.w <= 960, `Op overflows 960px width: ${JSON.stringify(op.rect)}`);
      assert.ok(op.rect.y + op.rect.h <= 640, `Op overflows 640px height: ${JSON.stringify(op.rect)}`);
    }
    for (const imgOp of drawImages) {
      assert.equal(imgOp.image, regCmd.image);
      assert.ok(imgOp.opacity > 0 && imgOp.opacity <= 1);
      assert.ok(imgOp.radius >= 0);
    }

    // Verify Sun icon (with PATH_ARC) is present in dark mode header & Canvas2DRenderer painted balanced frames
    assert.ok(drawPaths.some((op) => op.cmds.some((c) => c.tag === PATH_ARC)), "Expected Sun/Search/Info arc paths");
    assert.equal(spyCtx.saveDepth, 0, "Canvas2DRenderer must keep save/restore balanced");
    assert.ok(spyCtx.calls.some((c) => c[0] === "stroke"), "Expected Canvas2DRenderer to stroke vector icons");
    assert.ok(spyCtx.calls.some((c) => c[0] === "arc"), "Expected Canvas2DRenderer to draw Arc icon paths");

    // Verify DomA11yMirror mounted decorative A11Y_ROLE_IMAGE nodes cleanly
    const a11yImages = Array.from(a11y.nodes.values()).filter((n) => n.role === A11Y_ROLE_IMAGE);
    assert.ok(a11yImages.length >= 7);
    assert.equal(a11yImages[0].el.tagName, "SPAN");
    assert.equal(a11yImages[0].el.getAttribute("role"), "img");
    assert.equal(a11yImages[0].el.getAttribute("aria-hidden"), "true");

    // 2. Switching to Light mode swaps the header Sun icon to Moon (with PATH_CUBIC_TO)
    // and renders the registered RGBA8 badge via Canvas2DRenderer.drawImage
    const lightBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Light mode");
    assert.ok(lightBtn);
    const fLight = clickAt(host, lightBtn, BTN_LEFT);
    const lightPaths = fLight.renderOps.filter((op) => op.tag === OP_DRAW_PATH);
    assert.ok(lightPaths.some((op) => op.cmds.some((c) => c.tag === PATH_CUBIC_TO)), "Expected Moon crescent CubicTo path in light mode");
    assert.ok(spyCtx.calls.some((c) => c[0] === "drawImage"), "Expected Canvas2DRenderer to drawImage RGBA badge");

    // 3. Opening modal dialog emits the Alert OP_DRAW_PATH (closed triangle)
    const modalBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Open Dialog");
    assert.ok(modalBtn);
    const fModal = clickAt(host, modalBtn, BTN_LEFT);
    const modalPaths = fModal.renderOps.filter((op) => op.tag === OP_DRAW_PATH);
    assert.ok(modalPaths.some((op) => op.cmds.some((c) => c.tag === PATH_CLOSE)), "Expected Alert closed triangle path in modal");

    // Dismiss modal, switch to Tokens tab, and confirm Tokens badge DrawImage renders inside bounds
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_ESCAPE, ch: 0 });
    host.stepNow();
    const tokensBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Tokens");
    assert.ok(tokensBtn);
    const fTokens = clickAt(host, tokensBtn, BTN_LEFT);
    const tokenImages = fTokens.renderOps.filter((op) => op.tag === OP_DRAW_IMAGE);
    assert.ok(tokenImages.length >= 2, "Expected header + Tokens card DrawImage ops");
    assert.ok(tokenImages.some((op) => op.rect.w >= 26 && op.rect.h >= 26));

    // 4. Trap recovery re-instantiates DemoApp and re-emits CMD_REGISTER_IMAGE_RGBA automatically
    const recovery = await host.callTrappableForTest((exports) => {
      exports.ui_trigger_trap_for_test(0x54524150);
    });
    assert.equal(recovery.trapped, true);
    assert.equal(recovery.recovered, true);
    const recReg = recovery.frame.cmds.find((c) => c.tag === CMD_REGISTER_IMAGE_RGBA);
    assert.ok(recReg, "Expected recovered instance to re-emit CMD_REGISTER_IMAGE_RGBA");
    assert.equal(recReg.width, 16);
    assert.equal(recReg.height, 16);
    assert.equal(renderer.images.has(recReg.image), true);
    assert.ok(recovery.frame.renderOps.some((op) => op.tag === OP_DRAW_PATH));
    assert.ok(recovery.frame.renderOps.some((op) => op.tag === OP_DRAW_IMAGE && op.image === recReg.image));
    assert.equal(spyCtx.saveDepth, 0);
  } finally {
    host.destroy();
  }

  // 5. Narrow 390px viewport fits all DrawPath & DrawImage ops without clipping/overflow
  const narrowHost = await HemoUiHost.fromSource(wasmBytes, {
    width: 390,
    height: 640,
    dpr: 2,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  try {
    const fn1 = narrowHost.stepNow();
    const narrowPaths = fn1.renderOps.filter((op) => op.tag === OP_DRAW_PATH);
    const narrowImgs = fn1.renderOps.filter((op) => op.tag === OP_DRAW_IMAGE);
    assert.ok(narrowPaths.length >= 3);
    assert.ok(narrowImgs.length >= 1);
    for (const op of [...narrowPaths, ...narrowImgs]) {
      assert.ok(op.rect.w > 0 && op.rect.h > 0);
      assert.ok(op.rect.x >= 0 && op.rect.y >= 0);
      assert.ok(op.rect.x + op.rect.w <= 390, `Narrow op overflows 390px width: ${JSON.stringify(op.rect)}`);
      assert.ok(op.rect.y + op.rect.h <= 640, `Narrow op overflows 640px height: ${JSON.stringify(op.rect)}`);
    }
  } finally {
    narrowHost.destroy();
  }
});

test("hemoui-wire decodeFramePacket decodes M3 ops and rejects invalid/non-finite/oversized payloads", () => {
  function makePacket(renderOpsBuilder, opCount) {
    const chunks = [];
    const pushU8 = (v) => chunks.push(Uint8Array.of(v & 0xff));
    const pushU16 = (v) => { const a = new Uint8Array(2); new DataView(a.buffer).setUint16(0, v, true); chunks.push(a); };
    const pushU32 = (v) => { const a = new Uint8Array(4); new DataView(a.buffer).setUint32(0, v >>> 0, true); chunks.push(a); };
    const pushU64 = (v) => { const a = new Uint8Array(8); new DataView(a.buffer).setBigUint64(0, BigInt(v), true); chunks.push(a); };
    const pushF32 = (v) => { const a = new Uint8Array(4); new DataView(a.buffer).setFloat32(0, v, true); chunks.push(a); };
    const pushColor = (r, g, b, a) => { pushU8(r); pushU8(g); pushU8(b); pushU8(a); };
    const pushRect = (x, y, w, h) => { pushF32(x); pushF32(y); pushF32(w); pushF32(h); };

    pushU32(PROTOCOL_MAGIC);
    pushU16(PROTOCOL_VERSION);
    pushU16(0);
    pushU64(1);
    pushU64(1);
    pushU32(1);
    pushU32(NODE_NONE_INDEX);
    pushU32(0);
    pushF32(640);
    pushF32(480);
    pushU32(0); // render strings
    pushU32(opCount);
    renderOpsBuilder({ pushU8, pushU32, pushF32, pushColor, pushRect });
    pushU32(0); // a11y strings
    pushU32(0); // a11y deltas
    pushU32(0); // host cmds

    const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.byteLength; }
    return out;
  }

  const validBytes = makePacket(({ pushU8, pushF32, pushColor, pushRect }) => {
    pushU8(OP_BACKDROP_BLUR);
    pushRect(10, 20, 200, 100);
    pushF32(12);
    pushF32(14);
    pushColor(15, 23, 42, 160);

    pushU8(OP_FILL_GRADIENT_RECT);
    pushRect(10, 20, 200, 100);
    pushColor(30, 60, 120, 220);
    pushColor(60, 120, 220, 220);
    pushF32(135);
    pushF32(12);

    pushU8(OP_TOP_HIGHLIGHT);
    pushRect(10, 20, 200, 100);
    pushColor(255, 255, 255, 64);
    pushF32(12);
  }, 3);

  const decoded = decodeFramePacket(validBytes);
  assert.equal(decoded.renderOps.length, 3);
  assert.equal(decoded.renderOps[0].tag, OP_BACKDROP_BLUR);
  assert.equal(decoded.renderOps[0].blur, 14);
  assert.equal(decoded.renderOps[0].tint.a, 160);
  assert.equal(decoded.renderOps[1].tag, OP_FILL_GRADIENT_RECT);
  assert.equal(decoded.renderOps[1].angleDeg, 135);
  assert.equal(decoded.renderOps[1].colorEnd.b, 220);
  assert.equal(decoded.renderOps[2].tag, OP_TOP_HIGHLIGHT);
  assert.equal(decoded.renderOps[2].color.a, 64);

  // Reject blur > MAX_BACKDROP_BLUR
  assert.throws(() => decodeFramePacket(makePacket(({ pushU8, pushF32, pushColor, pushRect }) => {
    pushU8(OP_BACKDROP_BLUR);
    pushRect(0, 0, 50, 50);
    pushF32(4);
    pushF32(MAX_BACKDROP_BLUR + 0.5);
    pushColor(0, 0, 0, 0);
  }, 1)), RangeError);

  // Reject negative blur
  assert.throws(() => decodeFramePacket(makePacket(({ pushU8, pushF32, pushColor, pushRect }) => {
    pushU8(OP_BACKDROP_BLUR);
    pushRect(0, 0, 50, 50);
    pushF32(4);
    pushF32(-1);
    pushColor(0, 0, 0, 0);
  }, 1)), RangeError);

  // Reject NaN gradient angle
  assert.throws(() => decodeFramePacket(makePacket(({ pushU8, pushF32, pushColor, pushRect }) => {
    pushU8(OP_FILL_GRADIENT_RECT);
    pushRect(0, 0, 50, 50);
    pushColor(1, 2, 3, 255);
    pushColor(4, 5, 6, 255);
    pushF32(Number.NaN);
    pushF32(4);
  }, 1)), RangeError);

  // Reject negative TopHighlight radius
  assert.throws(() => decodeFramePacket(makePacket(({ pushU8, pushF32, pushColor, pushRect }) => {
    pushU8(OP_TOP_HIGHLIGHT);
    pushRect(0, 0, 50, 50);
    pushColor(255, 255, 255, 80);
    pushF32(-2);
  }, 1)), RangeError);
});

test("Canvas2DRenderer renders M3 BackdropBlur, FillGradientRect, TopHighlight, and reducedTransparency scrim", () => {
  const ctx = createSpy2DContext();
  const stops = [];
  ctx.filter = "none";
  ctx.createLinearGradient = (x0, y0, x1, y1) => {
    const g = { x0, y0, x1, y1, stops: [], addColorStop(t, c) { this.stops.push([t, c]); } };
    stops.push(g);
    return g;
  };
  const doc = createMockDocument();
  const blurCtx = createSpy2DContext();
  blurCtx.filter = "none";
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === "canvas") {
      el.getContext = () => blurCtx;
    }
    return el;
  };
  const canvas = { width: 0, height: 0, style: {}, ownerDocument: doc, getContext: () => ctx };
  const renderer = new Canvas2DRenderer(canvas);
  renderer.resize(300, 200, 2);

  const frame = {
    renderStrings: [],
    renderOps: [
      { tag: OP_FILL_RECT, rect: { x: 0, y: 0, w: 300, h: 200 }, color: { r: 10, g: 12, b: 18, a: 255 }, radius: 0 },
      { tag: OP_BACKDROP_BLUR, rect: { x: 20, y: 30, w: 140, h: 80 }, radius: 10, blur: 12, tint: { r: 20, g: 30, b: 50, a: 90 } },
      {
        tag: OP_FILL_GRADIENT_RECT,
        rect: { x: 20, y: 30, w: 140, h: 80 },
        colorStart: { r: 40, g: 80, b: 160, a: 220 },
        colorEnd: { r: 20, g: 40, b: 90, a: 220 },
        angleDeg: 180,
        radius: 10,
      },
      { tag: OP_TOP_HIGHLIGHT, rect: { x: 20, y: 30, w: 140, h: 80 }, color: { r: 255, g: 255, b: 255, a: 60 }, radius: 10 },
    ],
  };

  renderer.render(frame);
  assert.equal(ctx.saveDepth, 0);
  // BackdropBlur copied canvas into _blurCanvas with device-pixel padding and blitted back via clipped drawImage
  assert.ok(blurCtx.calls.some((c) => c[0] === "drawImage" && c[1] === canvas));
  assert.ok(ctx.calls.some((c) => c[0] === "drawImage" && c[6] === 0 && c[7] === 6 && c[8] === 184 && c[9] === 128));
  // FillGradientRect created a linear gradient and filled
  assert.equal(stops.length, 1);
  assert.equal(stops[0].stops.length, 2);
  // TopHighlight clipped and stroked 1px top band
  assert.ok(ctx.calls.some((c) => c[0] === "stroke" && c[3] === 1 && c[4] === "rgba(255, 255, 255, 0.2353)"));

  // reducedTransparency must suppress blur blit and draw solid >= 224/255 scrim fallback
  blurCtx.calls.length = 0;
  ctx.calls.length = 0;
  renderer.setReducedTransparency(true);
  renderer.render(frame);
  assert.ok(!blurCtx.calls.some((c) => c[0] === "drawImage"));
  assert.ok(ctx.calls.some((c) => c[0] === "fill" && typeof c[2] === "string" && c[2].startsWith("rgba(20, 30, 50,")));

  // Spy context without createLinearGradient safely falls back to FillRect
  const minCtx = createSpy2DContext();
  const minRenderer = new Canvas2DRenderer({ width: 0, height: 0, style: {}, ownerDocument: createMockDocument(), getContext: () => minCtx });
  minRenderer.resize(200, 120, 1);
  minRenderer.render({
    renderStrings: [],
    renderOps: [
      {
        tag: OP_FILL_GRADIENT_RECT,
        rect: { x: 4, y: 4, w: 60, h: 30 },
        colorStart: { r: 90, g: 100, b: 110, a: 255 },
        colorEnd: { r: 20, g: 30, b: 40, a: 255 },
        angleDeg: 90,
        radius: 6,
      },
    ],
  });
  assert.ok(minCtx.calls.some((c) => c[0] === "fill"));
  renderer.destroy();
  minRenderer.destroy();
});

test("WebGPURenderer mock handles 24-float M3 gradient, top highlight, single-upload multi-pass blur, and reducedTransparency", () => {
  const prevBufUsage = globalThis.GPUBufferUsage;
  const prevTexUsage = globalThis.GPUTextureUsage;
  globalThis.GPUBufferUsage = { UNIFORM: 1, STORAGE: 2, COPY_DST: 4 };
  globalThis.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 8 };
  try {
    const doc = createMockDocument();
    const surfaceCanvas = doc.createElement("canvas");
    const textCanvas = doc.createElement("canvas");
    const mainTextCtx = createSpy2DContext();
    const blurTextCtx = createSpy2DContext();
    let createdCount = 0;
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = (tag) => {
      const el = origCreate(tag);
      if (tag === "canvas") {
        createdCount++;
        const ctxRef = blurTextCtx;
        el.getContext = () => ctxRef;
      }
      return el;
    };
    textCanvas.getContext = () => mainTextCtx;

    const writeLogs = [];
    const renderPassLoads = [];
    const passDraws = [];
    let encoderCount = 0;
    let texturesCreated = 0;

    const mockDevice = {
      createBuffer({ size }) {
        return { size, destroy() {} };
      },
      createTexture(desc) {
        texturesCreated++;
        return { desc, createView() { return { texId: texturesCreated }; }, destroy() {} };
      },
      createSampler() {
        return {};
      },
      createBindGroup() {
        return {};
      },
      createCommandEncoder() {
        encoderCount++;
        return {
          beginRenderPass(desc) {
            renderPassLoads.push(desc.colorAttachments[0].loadOp);
            return {
              setPipeline() {},
              setBindGroup() {},
              draw(vc, ic, fv, fi) { passDraws.push({ vc, ic, fv, fi, loadOp: desc.colorAttachments[0].loadOp }); },
              end() {},
            };
          },
          finish() { return {}; },
        };
      },
      queue: {
        writeBuffer(buf, offset, data, dataOffset = 0, dataLen = undefined) {
          const byteLen = dataLen !== undefined ? dataLen * data.BYTES_PER_ELEMENT : data.byteLength;
          writeLogs.push({ encoderCount, size: buf.size, offset, len: byteLen });
        },
        submit() {},
      },
      lost: null,
    };
    const mockGpuCtx = { getCurrentTexture() { return { createView() { return {}; } }; } };
    const mockPipeline = { getBindGroupLayout() { return {}; } };
    const uniformBuf = mockDevice.createBuffer({ size: 16 });
    const blurBuf = mockDevice.createBuffer({ size: 32 });

    const gpu = new WebGPURenderer(
      surfaceCanvas,
      textCanvas,
      mockGpuCtx,
      mockDevice,
      "bgra8unorm",
      mockPipeline,
      uniformBuf,
      {
        blitPipeline: mockPipeline,
        blurPipeline: mockPipeline,
        sampler: {},
      },
    );
    gpu.resize(240, 160, 2);

    const frame = {
      renderStrings: [],
      renderOps: [
        { tag: OP_FILL_RECT, rect: { x: 0, y: 0, w: 240, h: 160 }, color: { r: 10, g: 14, b: 22, a: 255 }, radius: 0 },
        { tag: OP_BACKDROP_BLUR, rect: { x: 20, y: 20, w: 120, h: 60 }, radius: 10, blur: 10, tint: { r: 30, g: 40, b: 60, a: 120 } },
        {
          tag: OP_FILL_GRADIENT_RECT,
          rect: { x: 20, y: 20, w: 120, h: 60 },
          colorStart: { r: 50, g: 90, b: 180, a: 220 },
          colorEnd: { r: 20, g: 40, b: 80, a: 220 },
          angleDeg: 180,
          radius: 10,
        },
        { tag: OP_TOP_HIGHLIGHT, rect: { x: 20, y: 20, w: 120, h: 60 }, color: { r: 255, g: 255, b: 255, a: 70 }, radius: 10 },
      ],
    };

    gpu.render(frame);
    assert.equal(encoderCount, 1);
    // All buffer writes happened BEFORE createCommandEncoder (encoderCount === 0 during writes)
    assert.ok(writeLogs.length >= 2);
    assert.ok(writeLogs.every((w) => w.encoderCount === 0));
    // Instance stride is 24 floats (96 bytes): pre-blur batch (1 FillRect) + post-blur batch (gradient + highlight = 2)
    const instWrite = writeLogs.find((w) => w.len === 3 * 24 * 4);
    assert.ok(instWrite, "Expected single upload of 3 x 96-byte instances");
    // Multi-pass blur: pre-blur clear -> blur clear -> post-blur load
    assert.ok(renderPassLoads.includes("load"));
    assert.ok(passDraws.some((d) => d.ic === 1 && d.fi === 0));
    assert.ok(passDraws.some((d) => d.ic === 2 && d.fi === 1 && d.loadOp === "load"));
    // _textBlurCanvas drew source-atop tint (NOT double-tinted mainTextCtx)
    assert.ok(blurTextCtx.calls.some((c) => c[0] === "fillRect" && typeof c[5] === "string" && c[5].startsWith("rgba(30, 40, 60,")));
    assert.ok(mainTextCtx.calls.some((c) => c[0] === "clearRect"));

    // reducedTransparency disables multi-pass blur and keeps single pass with opaque tint fallback (1 + 1 + 2 = 4 instances)
    renderPassLoads.length = 0;
    passDraws.length = 0;
    gpu.setReducedTransparency(true);
    gpu.render(frame);
    assert.equal(passDraws.filter((d) => d.fi === 0 && d.ic === 4).length, 1);

    gpu.destroy();
  } finally {
    globalThis.GPUBufferUsage = prevBufUsage;
    globalThis.GPUTextureUsage = prevTexUsage;
  }
});

test("HemoUiHost forwards reducedTransparency option and media query changes to renderer and BATCH_FLAG_REDUCED_TRANSPARENCY", async () => {
  const wasmBytes = fs.readFileSync(wasmPath);
  let listener = null;
  let matchesReducedTransparency = true;
  const doc = createMockDocument();
  const canvas = doc.createElement("canvas");
  const spyCtx = createSpy2DContext();
  canvas.getContext = () => spyCtx;
  const renderer = new Canvas2DRenderer(canvas, { document: doc });

  const host = await HemoUiHost.fromSource(wasmBytes, {
    renderer,
    document: doc,
    width: 480,
    height: 360,
    dpr: 1,
    matchMedia: (q) => ({
      matches: q.includes("reduced-transparency") ? matchesReducedTransparency : false,
      addEventListener(_ev, fn) { if (q.includes("reduced-transparency")) listener = fn; },
      removeEventListener() {},
    }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  try {
    const pushedFlags = [];
    const origPush = host.exports.ui_push_events;
    host.exports = {
      ...host.exports,
      ui_push_events: (handle, ptr, len) => {
        const view = new DataView(host.memory.buffer, ptr >>> 0, len >>> 0);
        if (len >= 12) pushedFlags.push(view.getUint16(6, true));
        return origPush(handle, ptr, len);
      },
    };

    assert.equal(host._reducedTransparency, true);
    assert.equal(host.renderer.reducedTransparency, true);
    host.stepNow();
    assert.ok(pushedFlags.length >= 1);
    assert.equal((pushedFlags[pushedFlags.length - 1] & BATCH_FLAG_REDUCED_TRANSPARENCY) !== 0, true);

    assert.ok(listener, "Expected reduced-transparency media query listener");
    matchesReducedTransparency = false;
    listener({ matches: false });
    assert.equal(host._reducedTransparency, false);
    assert.equal(host.renderer.reducedTransparency, false);
    host.stepNow();
    assert.equal((pushedFlags[pushedFlags.length - 1] & BATCH_FLAG_REDUCED_TRANSPARENCY) !== 0, false);
  } finally {
    host.destroy();
  }
});

test("live web_demo.wasm with reducedMotion=true snaps Light/Dark theme and modal entrance in 1 frame", async () => {
  const wasmBytes = fs.readFileSync(wasmPath);
  const host = await HemoUiHost.fromSource(wasmBytes, {
    width: 1200,
    height: 700,
    dpr: 1,
    reducedMotion: true,
    reducedTransparency: false,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  try {
    const f1 = host.stepNow();
    const lightBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Light mode");
    assert.ok(lightBtn);
    const fLight = clickAt(host, lightBtn, BTN_LEFT);
    // Fix 3: With reducedMotion=true, Light background color snaps immediately AND needsRedraw is false on the same frame!
    assert.equal(fLight.header.needsRedraw, false, "Expected needsRedraw=false immediately on instant snap");
    const lightBg = fLight.renderOps.find((op) => op.tag === OP_FILL_RECT && op.rect && op.rect.w >= 1180);
    assert.ok(lightBg && lightBg.color.r > 230, "Expected immediate light canvas bg with reducedMotion=true");

    // Modal entrance with reducedMotion=true also snaps immediately to full backdrop blur & scale
    const modalBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Open Dialog");
    assert.ok(modalBtn);
    const fModal = clickAt(host, modalBtn, BTN_LEFT);
    assert.equal(fModal.header.needsRedraw, false, "Expected needsRedraw=false immediately on reducedMotion modal open");
    assert.ok(
      fModal.renderOps.some((op) => op.tag === OP_BACKDROP_BLUR && op.blur >= 10),
      "Expected immediate full modal backdrop blur with reducedMotion=true",
    );
    // Modal card must auto-compute height > 0 (not collapse under LayoutSpec.fixed_width)
    assert.ok(
      fModal.renderOps.some((op) => op.tag === OP_FILL_GRADIENT_RECT && op.rect.w >= 400 && op.rect.h >= 120),
      "Expected auto-height modal card >= 120px tall",
    );
  } finally {
    host.destroy();
  }

  // Animated mode: closing modal mid-flight clears needsRedraw immediately on that frame (0 extra rAFs)
  const animHost = await HemoUiHost.fromSource(wasmBytes, {
    width: 1000,
    height: 680,
    dpr: 1,
    reducedMotion: false,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  try {
    animHost.stepNow();
    animHost.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_CHARACTER, ch: "m".codePointAt(0) });
    const fOpen = animHost.stepNow();
    assert.equal(fOpen.header.needsRedraw, true);

    animHost.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_ESCAPE, ch: 0 });
    const fClosed = animHost.stepNow();
    assert.equal(fClosed.header.needsRedraw, false, "Expected needsRedraw=false immediately when closing modal mid-animation");
  } finally {
    animHost.destroy();
  }
});

test("live web_demo.wasm TextInput supports caret movement, selection, mid-string edit, SetImeArea, and UTF-8/CJK/emoji", async () => {
  const wasmBytes = fs.readFileSync(wasmPath);
  const host = await HemoUiHost.fromSource(wasmBytes, {
    width: 1000,
    height: 680,
    dpr: 1,
    reducedMotion: true,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  try {
    const f1 = host.stepNow();
    const textInput = findNodeRect(f1, A11Y_ROLE_TEXT_INPUT, "Type text");
    assert.ok(textInput);
    const fFocus = clickAt(host, textInput, BTN_LEFT);
    const imeStart = fFocus.cmds.find((c) => c.tag === CMD_SET_IME_AREA);
    assert.ok(imeStart);

    // Type "abcd", then ArrowLeft twice -> insert 'X' -> "abXcd"
    for (const ch of "abcd") {
      host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_CHARACTER, ch: ch.codePointAt(0) });
    }
    const fAbcd = host.stepNow();
    const imeEnd = fAbcd.cmds.find((c) => c.tag === CMD_SET_IME_AREA);
    assert.ok(imeEnd && imeEnd.rect.x > imeStart.rect.x, "Expected SetImeArea caret x to advance");

    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_LEFT, ch: 0 });
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_LEFT, ch: 0 });
    const fCaretMid = host.stepNow();
    const imeMid = fCaretMid.cmds.find((c) => c.tag === CMD_SET_IME_AREA);
    assert.ok(imeMid && imeMid.rect.x < imeEnd.rect.x, "Expected SetImeArea caret x to move left on ArrowLeft");

    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_CHARACTER, ch: "X".codePointAt(0) });
    // Home -> Delete removes 'a' -> "bXcd"
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_HOME, ch: 0 });
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_DELETE, ch: 0 });
    // End -> Shift+Left selects 'd' -> Backspace removes 'd' -> "bXc"
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_END, ch: 0 });
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_LEFT, ch: 0, mods: { shift: true } });
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_BACKSPACE, ch: 0 });
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_ENTER, ch: 0 });
    const fMidEdited = host.stepNow();
    assert.ok(
      fMidEdited.renderStrings.some((s) => s.includes("Submitted: bXc")),
      `Expected mid-string edit 'bXc', got ${JSON.stringify(fMidEdited.renderStrings)}`,
    );

    // Ctrl+A selects all -> IME commit UTF-8 CJK + emoji replaces entire string safely
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_CHARACTER, ch: "a".codePointAt(0), mods: { ctrl: true } });
    host.enqueueEvent({ type: EV_IME_COMMIT, text: "日本🚀" });
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_LEFT, ch: 0 });
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_BACKSPACE, ch: 0 });
    host.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_ENTER, ch: 0 });
    const fUtf8 = host.stepNow();
    // Backspace before rocket emoji removes '本', leaving "日🚀"
    assert.ok(
      fUtf8.renderStrings.some((s) => s.includes("Submitted: 日🚀")),
      `Expected UTF-8 boundary-safe edit '日🚀', got ${JSON.stringify(fUtf8.renderStrings)}`,
    );
  } finally {
    host.destroy();
  }
});

test("live web_demo.wasm renders WordWrap at desktop & 390px mobile, Ellipsis truncation, tactile gradients/highlights/blur, and reducedTransparency", async () => {
  const wasmBytes = fs.readFileSync(wasmPath);

  // 1. Desktop: tactile gradients + top highlights + modal backdrop blur + Ellipsis status truncation
  const desk = await HemoUiHost.fromSource(wasmBytes, {
    width: 1000,
    height: 680,
    dpr: 1,
    reducedMotion: true,
    reducedTransparency: false,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  try {
    const f1 = desk.stepNow();
    assert.ok(f1.renderOps.some((op) => op.tag === OP_FILL_GRADIENT_RECT), "Expected tactile OP_FILL_GRADIENT_RECT on cards/buttons");
    assert.ok(f1.renderOps.some((op) => op.tag === OP_TOP_HIGHLIGHT), "Expected 1px OP_TOP_HIGHLIGHT on cards/buttons");

    // Submit long note so desktop status line truncates cleanly with Ellipsis "..."
    const textInput = findNodeRect(f1, A11Y_ROLE_TEXT_INPUT, "Type text");
    assert.ok(textInput);
    clickAt(desk, textInput, BTN_LEFT);
    desk.enqueueEvent({
      type: EV_IME_COMMIT,
      text: "Very long note designed to test single-line ellipsis truncation on desktop status bar and multiline WordWrap on 390px mobile",
    });
    desk.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_ENTER, ch: 0 });
    const fEllip = desk.stepNow();
    assert.ok(
      fEllip.renderStrings.some((s) => s.startsWith("Submitted:") && s.endsWith("...")),
      `Expected Ellipsis-truncated desktop status string, got ${JSON.stringify(fEllip.renderStrings)}`,
    );

    // Open modal -> emits BackdropBlur for both modal scrim and modal card
    const modalBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Open Dialog");
    assert.ok(modalBtn);
    const fModal = clickAt(desk, modalBtn, BTN_LEFT);
    const blurOps = fModal.renderOps.filter((op) => op.tag === OP_BACKDROP_BLUR);
    assert.ok(blurOps.length >= 2, `Expected scrim + modal OP_BACKDROP_BLUR ops, got ${blurOps.length}`);
    assert.ok(
      fModal.renderStrings.some((s) => s.includes("Mirrored into DOM")),
      "Expected WordWrap modal description",
    );
  } finally {
    desk.destroy();
  }

  // 2. Reduced transparency suppresses BackdropBlur and renders >= 224 alpha modal scrim
  const rtHost = await HemoUiHost.fromSource(wasmBytes, {
    width: 1000,
    height: 680,
    dpr: 1,
    reducedMotion: true,
    reducedTransparency: true,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  try {
    const f1 = rtHost.stepNow();
    const modalBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Open Dialog");
    assert.ok(modalBtn);
    const fModal = clickAt(rtHost, modalBtn, BTN_LEFT);
    assert.equal(
      fModal.renderOps.some((op) => op.tag === OP_BACKDROP_BLUR),
      false,
      "Expected zero OP_BACKDROP_BLUR when reducedTransparency=true",
    );
    assert.ok(
      fModal.renderOps.some((op) => op.tag === OP_FILL_RECT && op.rect.w >= 990 && op.color.a >= 224),
      "Expected solid scrim >= 224 alpha when reducedTransparency=true",
    );
  } finally {
    rtHost.destroy();
  }

  // 3. Narrow 390px mobile viewport: WordWrap wraps both initial mono status & long note across >=2 lines within 390px bounds
  const mobDoc = createMockDocument();
  const mobCanvas = mobDoc.createElement("canvas");
  const seenFonts = [];
  const mobCtx = createSpy2DContext();
  mobCtx.measureText = (s) => {
    seenFonts.push(mobCtx.font);
    const isMono = mobCtx.font.includes("monospace");
    return { width: s.length * (isMono ? 7.5 : 6.0) };
  };
  mobCanvas.getContext = () => mobCtx;
  const mobRenderer = new Canvas2DRenderer(mobCanvas, { document: mobDoc });
  const mob = await HemoUiHost.fromSource(wasmBytes, {
    width: 390,
    height: 640,
    dpr: 2,
    renderer: mobRenderer,
    document: mobDoc,
    reducedMotion: true,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  try {
    const f1 = mob.stepNow();
    // Fix 1 + 2: initial mono_muted status "Ready — click Fetch API to test non-blocking fetch" wraps cleanly at 390px
    const initStatusLines = f1.renderOps.filter((op) => {
      if (op.tag !== OP_DRAW_TEXT) return false;
      const txt = f1.renderStrings[op.textIndex] ?? "";
      return txt.includes("Ready") || txt.includes("Fetch API") || txt.includes("non-blocking");
    });
    assert.ok(initStatusLines.length >= 1 && initStatusLines.every((op) => op.rect.h > 0 && op.rect.x + op.rect.w <= 390));
    assert.ok(seenFonts.some((f) => f.includes("monospace")), "Expected hemoui_measure_text_styled to select monospace font");

    const textInput = findNodeRect(f1, A11Y_ROLE_TEXT_INPUT, "Type text");
    assert.ok(textInput);
    clickAt(mob, textInput, BTN_LEFT);
    mob.enqueueEvent({
      type: EV_IME_COMMIT,
      text: "Long mobile status description wrapping cleanly across multiple lines inside 390px viewport",
    });
    mob.enqueueEvent({ type: EV_KEY_DOWN, keyKind: KEY_ENTER, ch: 0 });
    const fWrap = mob.stepNow();
    const wrappedLines = fWrap.renderOps.filter((op) => {
      if (op.tag !== OP_DRAW_TEXT) return false;
      if (op.rect.y < textInput.y + textInput.h) return false;
      const txt = fWrap.renderStrings[op.textIndex] ?? "";
      return (
        txt.includes("Submitted:") ||
        txt.includes("wrapping") ||
        txt.includes("viewport") ||
        txt.includes("Ready")
      );
    });
    assert.ok(wrappedLines.length >= 2, `Expected >=2 wrapped lines in 390px mobile view, got ${wrappedLines.length}`);
    for (const op of wrappedLines) {
      assert.ok(op.rect.h > 0, "Wrapped line height must be > 0");
      assert.ok(op.rect.x >= 0 && op.rect.x + op.rect.w <= 390, `Wrapped text overflows 390px: ${JSON.stringify(op.rect)}`);
    }
  } finally {
    mob.destroy();
  }
});

test("WebGPURenderer clears _sceneTexA before sampling when OP_BACKDROP_BLUR is first op and threads mono/weight in measureText", () => {
  const prevBufUsage = globalThis.GPUBufferUsage;
  const prevTexUsage = globalThis.GPUTextureUsage;
  globalThis.GPUBufferUsage = { UNIFORM: 1, STORAGE: 2, COPY_DST: 4 };
  globalThis.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 8 };
  try {
    const doc = createMockDocument();
    const surfaceCanvas = doc.createElement("canvas");
    const textCanvas = doc.createElement("canvas");
    const textCtx = createSpy2DContext();
    const seenFonts = [];
    textCtx.measureText = (s) => {
      seenFonts.push(textCtx.font);
      return { width: s.length * 8 };
    };
    textCanvas.getContext = () => textCtx;

    const passHistory = [];
    let texCounter = 0;
    const mockDevice = {
      createBuffer({ size }) { return { size, destroy() {} }; },
      createTexture() {
        const id = ++texCounter;
        return { id, createView() { return { texId: id }; }, destroy() {} };
      },
      createSampler() { return {}; },
      createBindGroup() { return {}; },
      createCommandEncoder() {
        return {
          beginRenderPass(desc) {
            const entry = {
              texId: desc.colorAttachments[0].view.texId ?? "swap",
              loadOp: desc.colorAttachments[0].loadOp,
              draws: 0,
            };
            passHistory.push(entry);
            return {
              setPipeline() {},
              setBindGroup() {},
              draw() { entry.draws++; },
              end() {},
            };
          },
          finish() { return {}; },
        };
      },
      queue: { writeBuffer() {}, submit() {} },
      lost: null,
    };
    const mockGpuCtx = { getCurrentTexture() { return { createView() { return { texId: "swap" }; } }; } };
    const mockPipeline = { getBindGroupLayout() { return {}; } };
    const gpu = new WebGPURenderer(
      surfaceCanvas,
      textCanvas,
      mockGpuCtx,
      mockDevice,
      "bgra8unorm",
      mockPipeline,
      mockDevice.createBuffer({ size: 16 }),
      { blitPipeline: mockPipeline, blurPipeline: mockPipeline, sampler: {} },
    );
    gpu.resize(200, 120, 1);

    gpu.measureText("abc", 12, true, 700);
    assert.ok(seenFonts[0].startsWith("700 12px ") && seenFonts[0].includes("monospace"));

    // OP_BACKDROP_BLUR as the very first render op (zero prior SDF ops)
    gpu.render({
      renderStrings: [],
      renderOps: [
        { tag: OP_BACKDROP_BLUR, rect: { x: 10, y: 10, w: 80, h: 40 }, radius: 8, blur: 10, tint: { r: 20, g: 30, b: 40, a: 120 } },
      ],
    });
    // Pass 0 must clear _sceneTexA (texId=1, draws=0) BEFORE pass 1 samples it into _sceneTexB (texId=2)
    assert.ok(passHistory.length >= 3);
    assert.equal(passHistory[0].texId, 1);
    assert.equal(passHistory[0].loadOp, "clear");
    assert.equal(passHistory[0].draws, 0);
    assert.equal(passHistory[1].texId, 2);
    assert.equal(passHistory[1].loadOp, "clear");
    assert.equal(passHistory[1].draws, 1);
    gpu.destroy();
  } finally {
    globalThis.GPUBufferUsage = prevBufUsage;
    globalThis.GPUTextureUsage = prevTexUsage;
  }
});
