import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  A11Y_ROLE_BUTTON,
  A11Y_ROLE_DIALOG,
  A11Y_ROLE_TEXT_INPUT,
  BTN_LEFT,
  BTN_MIDDLE,
  BTN_RIGHT,
  BTN_X1,
  BTN_X2,
  HemoUiHost,
  CMD_HTTP_REQUEST,
  CMD_SET_CURSOR,
  CMD_SET_IME_AREA,
  CMD_SET_TIMER,
  CURSOR_NOT_ALLOWED,
  CURSOR_POINTER,
  CURSOR_TEXT,
  DomA11yMirror,
  EV_IME_COMMIT,
  EV_IME_PREEDIT,
  EV_KEY_DOWN,
  EV_POINTER_DOWN,
  EV_POINTER_MOVE,
  EV_POINTER_UP,
  EV_SCROLL,
  KEY_CHARACTER,
  KEY_ENTER,
  KEY_ESCAPE,
  OP_DRAW_TEXT,
  OP_STROKE_RECT,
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
    assert.ok(fHoverBtn.renderOps.some((op) => op.tag === OP_STROKE_RECT && op.width === 2));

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

    // Toggle Light mode in-place via StyleSheet.update
    const lightBtn = findNodeRect(f1, A11Y_ROLE_BUTTON, "Light mode");
    assert.ok(lightBtn);
    const fLight = clickAt(host, lightBtn, BTN_LEFT);
    assert.ok(fLight.renderStrings.some((s) => s === "Dark mode"));
    const lightCanvasBg = fLight.renderOps.find((op) => op.color && op.rect && op.rect.w >= 1180);
    assert.ok(lightCanvasBg && lightCanvasBg.color.r > 230, "Expected light canvas background after theme swap");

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
