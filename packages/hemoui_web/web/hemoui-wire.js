// Zero-dependency binary wire protocol v1 codec mirroring `packages/hemoui_web/src/protocol.blood`.

export const PROTOCOL_MAGIC = 0x57495548; // "HUIW" little-endian
export const PROTOCOL_VERSION = 1;

export const MAX_PATH_CMDS_PER_OP = 4096;
export const MAX_PATH_CMDS_TOTAL = 65536;
export const MAX_IMAGE_DIM = 4096;
export const MAX_IMAGE_BYTES = 4194304;
export const MAX_FRAME_DT_MS = 250.0;
export const MAX_BACKDROP_BLUR = 64.0;

export const BATCH_FLAG_RESYNC_A11Y = 1;
export const BATCH_FLAG_REDUCED_MOTION = 2;
export const BATCH_FLAG_REDUCED_TRANSPARENCY = 4;

export const FRAME_FLAG_FULL_A11Y_RESET = 1;
export const FRAME_FLAG_IME_ACTIVE = 2;
export const FRAME_FLAG_NEEDS_REDRAW = 4;

export const NODE_NONE_INDEX = 0xffffffff;

export const EV_WINDOW_RESIZED = 0;
export const EV_POINTER_MOVE = 1;
export const EV_POINTER_DOWN = 2;
export const EV_POINTER_UP = 3;
export const EV_SCROLL = 4;
export const EV_KEY_DOWN = 5;
export const EV_IME_PREEDIT = 6;
export const EV_IME_COMMIT = 7;
export const EV_IME_CANCEL = 8;
export const EV_HTTP_RESPONSE = 9;
export const EV_TIMER_FIRED = 10;
export const EV_FRAME_TICK = 11;

export const BTN_LEFT = 0;
export const BTN_RIGHT = 1;
export const BTN_MIDDLE = 2;
export const BTN_X1 = 3;
export const BTN_X2 = 4;

export const KEY_CHARACTER = 0;
export const KEY_ENTER = 1;
export const KEY_ESCAPE = 2;
export const KEY_TAB = 3;
export const KEY_BACKSPACE = 4;
export const KEY_DELETE = 5;
export const KEY_LEFT = 6;
export const KEY_RIGHT = 7;
export const KEY_UP = 8;
export const KEY_DOWN = 9;
export const KEY_HOME = 10;
export const KEY_END = 11;

export const OP_SHADOW_RECT = 0;
export const OP_FILL_RECT = 1;
export const OP_STROKE_RECT = 2;
export const OP_PUSH_CLIP = 3;
export const OP_POP_CLIP = 4;
export const OP_DRAW_TEXT = 5;
export const OP_DRAW_PATH = 6;
export const OP_DRAW_IMAGE = 7;
export const OP_FILL_GRADIENT_RECT = 8;
export const OP_TOP_HIGHLIGHT = 9;
export const OP_BACKDROP_BLUR = 10;

export const PATH_MOVE_TO = 0;
export const PATH_LINE_TO = 1;
export const PATH_QUAD_TO = 2;
export const PATH_CUBIC_TO = 3;
export const PATH_ARC = 4;
export const PATH_CLOSE = 5;

export const ALIGN_START = 0;
export const ALIGN_CENTER = 1;
export const ALIGN_END = 2;
export const ALIGN_STRETCH = 3;

export const A11Y_ROLE_WINDOW = 0;
export const A11Y_ROLE_GROUP = 1;
export const A11Y_ROLE_LABEL = 2;
export const A11Y_ROLE_BUTTON = 3;
export const A11Y_ROLE_TEXT_INPUT = 4;
export const A11Y_ROLE_SCROLL_AREA = 5;
export const A11Y_ROLE_DIALOG = 6;
export const A11Y_ROLE_IMAGE = 7;

export const A11Y_UPSERT = 0;
export const A11Y_REMOVE = 1;
export const A11Y_FOCUS_CHANGED = 2;

export const CMD_SET_CURSOR = 0;
export const CMD_SET_CLIPBOARD = 1;
export const CMD_SET_IME_AREA = 2;
export const CMD_HTTP_REQUEST = 3;
export const CMD_SET_TIMER = 4;
export const CMD_REQUEST_REDRAW = 5;
export const CMD_REGISTER_IMAGE_URI = 6;
export const CMD_REGISTER_IMAGE_RGBA = 7;
export const CMD_RELEASE_IMAGE = 8;

export const CURSOR_DEFAULT = 0;
export const CURSOR_POINTER = 1;
export const CURSOR_TEXT = 2;
export const CURSOR_NOT_ALLOWED = 3;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

class ByteWriter {
  constructor(initialCap = 256) {
    this.buf = new Uint8Array(initialCap);
    this.view = new DataView(this.buf.buffer);
    this.len = 0;
  }

  ensure(extra) {
    const need = this.len + extra;
    if (need <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < need) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.len), 0);
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v) {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }

  u16(v) {
    this.ensure(2);
    this.view.setUint16(this.len, v & 0xffff, true);
    this.len += 2;
  }

  u32(v) {
    this.ensure(4);
    this.view.setUint32(this.len, v >>> 0, true);
    this.len += 4;
  }

  u64(v) {
    this.ensure(8);
    this.view.setBigUint64(this.len, BigInt(v), true);
    this.len += 8;
  }

  f32(v) {
    this.ensure(4);
    this.view.setFloat32(this.len, Number.isFinite(v) ? v : 0, true);
    this.len += 4;
  }

  bytes(arr) {
    const src = arr instanceof Uint8Array ? arr : new Uint8Array(arr);
    this.ensure(src.length);
    this.buf.set(src, this.len);
    this.len += src.length;
  }

  str(s) {
    const encoded = textEncoder.encode(s ?? "");
    this.u32(encoded.length);
    this.bytes(encoded);
  }

  finish() {
    return this.buf.subarray(0, this.len);
  }
}

class ByteReader {
  constructor(bytes) {
    this.bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.pos = 0;
  }

  remaining() {
    return this.bytes.byteLength - this.pos;
  }

  need(n) {
    if (n < 0 || this.pos + n > this.bytes.byteLength) {
      throw new RangeError(`HemoUI wire packet truncated at offset ${this.pos} (needed ${n})`);
    }
  }

  u8() {
    this.need(1);
    return this.bytes[this.pos++];
  }

  u16() {
    this.need(2);
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u32() {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  u64() {
    this.need(8);
    const v = this.view.getBigUint64(this.pos, true);
    this.pos += 8;
    return v;
  }

  f32() {
    this.need(4);
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    if (!Number.isFinite(v)) {
      throw new RangeError(`HemoUI wire packet contains non-finite float at offset ${this.pos - 4}`);
    }
    return v;
  }

  color() {
    const r = this.u8();
    const g = this.u8();
    const b = this.u8();
    const a = this.u8();
    return { r, g, b, a };
  }

  rect() {
    return { x: this.f32(), y: this.f32(), w: this.f32(), h: this.f32() };
  }

  str() {
    const len = this.u32();
    this.need(len);
    const slice = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return textDecoder.decode(slice);
  }
}

export function encodeModifiers(mods) {
  if (!mods) return 0;
  let bits = 0;
  if (mods.shift || mods.shiftKey) bits |= 1;
  if (mods.ctrl || mods.ctrlKey) bits |= 2;
  if (mods.alt || mods.altKey) bits |= 4;
  if (mods.meta || mods.metaKey) bits |= 8;
  return bits;
}

export function mapDomButtonToWire(domButton) {
  // DOM MouseEvent.button: 0=Left, 1=Middle, 2=Right, 3=X1, 4=X2
  // hemoui_core:          0=Left, 1=Right,  2=Middle, 3=X1, 4=X2
  switch (domButton) {
    case 0: return BTN_LEFT;
    case 1: return BTN_MIDDLE;
    case 2: return BTN_RIGHT;
    case 3: return BTN_X1;
    case 4: return BTN_X2;
    default: return BTN_LEFT;
  }
}

export function mapDomKeyToWire(key) {
  switch (key) {
    case "Enter": return { kind: KEY_ENTER, ch: 0 };
    case "Escape": return { kind: KEY_ESCAPE, ch: 0 };
    case "Tab": return { kind: KEY_TAB, ch: 0 };
    case "Backspace": return { kind: KEY_BACKSPACE, ch: 0 };
    case "Delete": return { kind: KEY_DELETE, ch: 0 };
    case "ArrowLeft": return { kind: KEY_LEFT, ch: 0 };
    case "ArrowRight": return { kind: KEY_RIGHT, ch: 0 };
    case "ArrowUp": return { kind: KEY_UP, ch: 0 };
    case "ArrowDown": return { kind: KEY_DOWN, ch: 0 };
    case "Home": return { kind: KEY_HOME, ch: 0 };
    case "End": return { kind: KEY_END, ch: 0 };
    default: {
      if (typeof key === "string" && key.length > 0) {
        const chars = Array.from(key);
        if (chars.length === 1) {
          const cp = chars[0].codePointAt(0);
          if (cp !== undefined && cp <= 0x10ffff) {
            return { kind: KEY_CHARACTER, ch: cp };
          }
        }
      }
      return null;
    }
  }
}

export function encodeEventBatch(events, flags = 0) {
  const w = new ByteWriter(64 + events.length * 24);
  w.u32(PROTOCOL_MAGIC);
  w.u16(PROTOCOL_VERSION);
  w.u16(flags);
  w.u32(events.length);

  for (const ev of events) {
    const win = ev.window ?? 1;
    switch (ev.type) {
      case EV_WINDOW_RESIZED:
        w.u8(EV_WINDOW_RESIZED);
        w.u32(win);
        w.f32(ev.width);
        w.f32(ev.height);
        w.f32(ev.scale > 0 ? ev.scale : 1);
        break;
      case EV_POINTER_MOVE:
        w.u8(EV_POINTER_MOVE);
        w.u32(win);
        w.f32(ev.x);
        w.f32(ev.y);
        w.u8(encodeModifiers(ev.mods));
        break;
      case EV_POINTER_DOWN:
        w.u8(EV_POINTER_DOWN);
        w.u32(win);
        w.f32(ev.x);
        w.f32(ev.y);
        w.u8(ev.button ?? BTN_LEFT);
        w.u8(ev.clickCount ?? 1);
        w.u8(encodeModifiers(ev.mods));
        break;
      case EV_POINTER_UP:
        w.u8(EV_POINTER_UP);
        w.u32(win);
        w.f32(ev.x);
        w.f32(ev.y);
        w.u8(ev.button ?? BTN_LEFT);
        w.u8(encodeModifiers(ev.mods));
        break;
      case EV_SCROLL:
        w.u8(EV_SCROLL);
        w.u32(win);
        w.f32(ev.x);
        w.f32(ev.y);
        w.f32(ev.dx);
        w.f32(ev.dy);
        w.u8(encodeModifiers(ev.mods));
        break;
      case EV_KEY_DOWN:
        w.u8(EV_KEY_DOWN);
        w.u32(win);
        w.u8(ev.keyKind);
        w.u32(ev.ch ?? 0);
        w.u8(encodeModifiers(ev.mods));
        w.u8(ev.repeat ? 1 : 0);
        break;
      case EV_IME_PREEDIT:
        w.u8(EV_IME_PREEDIT);
        w.u32(win);
        w.u32(ev.cursorByte ?? 0);
        w.str(ev.text ?? "");
        break;
      case EV_IME_COMMIT:
        w.u8(EV_IME_COMMIT);
        w.u32(win);
        w.str(ev.text ?? "");
        break;
      case EV_IME_CANCEL:
        w.u8(EV_IME_CANCEL);
        w.u32(win);
        break;
      case EV_HTTP_RESPONSE: {
        const body = ev.body instanceof Uint8Array
          ? ev.body
          : typeof ev.body === "string"
            ? textEncoder.encode(ev.body)
            : new Uint8Array(ev.body ?? []);
        w.u8(EV_HTTP_RESPONSE);
        w.u64(ev.reqId);
        w.u32(ev.status >>> 0);
        w.u32(body.length);
        w.bytes(body);
        break;
      }
      case EV_TIMER_FIRED:
        w.u8(EV_TIMER_FIRED);
        w.u64(ev.timerId);
        break;
      case EV_FRAME_TICK:
        w.u8(EV_FRAME_TICK);
        w.f32(ev.dtMs ?? 0);
        break;
      default:
        throw new Error(`Unknown HemoUI wire event type: ${ev.type}`);
    }
  }
  return w.finish();
}

export function decodeFramePacket(bytes) {
  const r = new ByteReader(bytes);
  const magic = r.u32();
  if (magic !== PROTOCOL_MAGIC) {
    throw new Error(`Invalid HemoUI frame magic: 0x${magic.toString(16)}`);
  }
  const version = r.u16();
  if (version !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported HemoUI wire version: ${version}`);
  }
  const flags = r.u16();
  const frameNumber = r.u64();
  const layoutPasses = r.u64();
  const windowId = r.u32();
  const focusedIndex = r.u32();
  const focusedGeneration = r.u32();
  const viewportW = r.f32();
  const viewportH = r.f32();

  const header = {
    flags,
    fullA11yReset: (flags & FRAME_FLAG_FULL_A11Y_RESET) !== 0,
    imeActive: (flags & FRAME_FLAG_IME_ACTIVE) !== 0,
    needsRedraw: (flags & FRAME_FLAG_NEEDS_REDRAW) !== 0,
    frameNumber,
    layoutPasses,
    windowId,
    focused: { index: focusedIndex, generation: focusedGeneration },
    viewport: { w: viewportW, h: viewportH },
  };

  const renderStringCount = r.u32();
  const renderStrings = new Array(renderStringCount);
  for (let i = 0; i < renderStringCount; i++) {
    renderStrings[i] = r.str();
  }

  const opCount = r.u32();
  const renderOps = new Array(opCount);
  let totalPathCmds = 0;
  for (let i = 0; i < opCount; i++) {
    const tag = r.u8();
    switch (tag) {
      case OP_SHADOW_RECT:
        renderOps[i] = {
          tag,
          rect: r.rect(),
          color: r.color(),
          blur: r.f32(),
          offsetY: r.f32(),
          radius: r.f32(),
        };
        break;
      case OP_FILL_RECT:
        renderOps[i] = { tag, rect: r.rect(), color: r.color(), radius: r.f32() };
        break;
      case OP_STROKE_RECT:
        renderOps[i] = {
          tag,
          rect: r.rect(),
          color: r.color(),
          width: r.f32(),
          radius: r.f32(),
        };
        break;
      case OP_PUSH_CLIP:
        renderOps[i] = { tag, rect: r.rect() };
        break;
      case OP_POP_CLIP:
        renderOps[i] = { tag };
        break;
      case OP_DRAW_TEXT:
        renderOps[i] = {
          tag,
          rect: r.rect(),
          textIndex: r.u32(),
          color: r.color(),
          align: r.u8(),
          fontSize: r.f32(),
          fontWeight: r.u16(),
          mono: r.u8() !== 0,
        };
        break;
      case OP_DRAW_PATH: {
        const rect = r.rect();
        const viewW = r.f32();
        const viewH = r.f32();
        if (!(viewW > 0 && viewH > 0)) {
          throw new RangeError(`Invalid HemoUI DrawPath viewBox (${viewW}x${viewH})`);
        }
        const fillColor = r.color();
        const strokeColor = r.color();
        const strokeWidth = r.f32();
        if (!(strokeWidth >= 0)) {
          throw new RangeError(`Invalid HemoUI DrawPath strokeWidth (${strokeWidth})`);
        }
        const fillEvenOdd = r.u8() !== 0;
        const cmdCount = r.u32();
        if (cmdCount > MAX_PATH_CMDS_PER_OP) {
          throw new RangeError(`HemoUI DrawPath cmdCount exceeds limit (${cmdCount} > ${MAX_PATH_CMDS_PER_OP})`);
        }
        if (totalPathCmds + cmdCount > MAX_PATH_CMDS_TOTAL) {
          throw new RangeError(`HemoUI total PathCmds exceeds limit (${totalPathCmds + cmdCount} > ${MAX_PATH_CMDS_TOTAL})`);
        }
        totalPathCmds += cmdCount;
        const cmds = new Array(cmdCount);
        for (let j = 0; j < cmdCount; j++) {
          const ptag = r.u8();
          switch (ptag) {
            case PATH_MOVE_TO:
            case PATH_LINE_TO:
              cmds[j] = { tag: ptag, x: r.f32(), y: r.f32() };
              break;
            case PATH_QUAD_TO:
              cmds[j] = { tag: ptag, cx: r.f32(), cy: r.f32(), x: r.f32(), y: r.f32() };
              break;
            case PATH_CUBIC_TO:
              cmds[j] = {
                tag: ptag,
                c1x: r.f32(),
                c1y: r.f32(),
                c2x: r.f32(),
                c2y: r.f32(),
                x: r.f32(),
                y: r.f32(),
              };
              break;
            case PATH_ARC: {
              const cx = r.f32();
              const cy = r.f32();
              const radius = r.f32();
              if (!(radius >= 0)) {
                throw new RangeError(`Invalid HemoUI PathCmd.Arc radius (${radius})`);
              }
              const startAngle = r.f32();
              const endAngle = r.f32();
              const ccw = r.u8() !== 0;
              cmds[j] = { tag: ptag, cx, cy, r: radius, startAngle, endAngle, ccw };
              break;
            }
            case PATH_CLOSE:
              cmds[j] = { tag: ptag };
              break;
            default:
              throw new Error(`Unknown HemoUI path cmd tag: ${ptag}`);
          }
        }
        renderOps[i] = {
          tag,
          rect,
          viewW,
          viewH,
          fillColor,
          strokeColor,
          strokeWidth,
          fillEvenOdd,
          cmds,
        };
        break;
      }
      case OP_DRAW_IMAGE: {
        const rect = r.rect();
        const image = r.u32();
        const radius = r.f32();
        if (!(radius >= 0)) {
          throw new RangeError(`Invalid HemoUI DrawImage radius (${radius})`);
        }
        const opacity = r.f32();
        if (!(opacity >= 0 && opacity <= 1)) {
          throw new RangeError(`Invalid HemoUI DrawImage opacity (${opacity})`);
        }
        renderOps[i] = { tag, rect, image, radius, opacity };
        break;
      }
      case OP_FILL_GRADIENT_RECT: {
        const rect = r.rect();
        const colorStart = r.color();
        const colorEnd = r.color();
        const angleDeg = r.f32();
        const radius = r.f32();
        if (!(radius >= 0)) {
          throw new RangeError(`Invalid HemoUI FillGradientRect radius (${radius})`);
        }
        renderOps[i] = { tag, rect, colorStart, colorEnd, angleDeg, radius };
        break;
      }
      case OP_TOP_HIGHLIGHT: {
        const rect = r.rect();
        const color = r.color();
        const radius = r.f32();
        if (!(radius >= 0)) {
          throw new RangeError(`Invalid HemoUI TopHighlight radius (${radius})`);
        }
        renderOps[i] = { tag, rect, color, radius };
        break;
      }
      case OP_BACKDROP_BLUR: {
        const rect = r.rect();
        const radius = r.f32();
        if (!(radius >= 0)) {
          throw new RangeError(`Invalid HemoUI BackdropBlur radius (${radius})`);
        }
        const blur = r.f32();
        if (!(blur >= 0)) {
          throw new RangeError(`Invalid HemoUI BackdropBlur blur (${blur})`);
        }
        if (blur > MAX_BACKDROP_BLUR) {
          throw new RangeError(`HemoUI BackdropBlur blur exceeds limit (${blur} > ${MAX_BACKDROP_BLUR})`);
        }
        const tint = r.color();
        renderOps[i] = { tag, rect, radius, blur, tint };
        break;
      }
      default:
        throw new Error(`Unknown HemoUI render op tag: ${tag}`);
    }
  }

  const a11yStringCount = r.u32();
  const a11yStrings = new Array(a11yStringCount);
  for (let i = 0; i < a11yStringCount; i++) {
    a11yStrings[i] = r.str();
  }

  const deltaCount = r.u32();
  const a11yDeltas = new Array(deltaCount);
  for (let i = 0; i < deltaCount; i++) {
    const tag = r.u8();
    if (tag === A11Y_UPSERT) {
      const idIndex = r.u32();
      const idGen = r.u32();
      const parentIndex = r.u32();
      const parentGen = r.u32();
      const role = r.u8();
      const nodeFlags = r.u8();
      const bounds = r.rect();
      const nameIndex = r.u32();
      const valueIndex = r.u32();
      a11yDeltas[i] = {
        tag,
        node: {
          id: { index: idIndex, generation: idGen },
          parent: { index: parentIndex, generation: parentGen },
          role,
          focused: (nodeFlags & 1) !== 0,
          disabled: (nodeFlags & 2) !== 0,
          bounds,
          name: nameIndex !== NODE_NONE_INDEX ? (a11yStrings[nameIndex] ?? "") : "",
          value: valueIndex !== NODE_NONE_INDEX ? (a11yStrings[valueIndex] ?? "") : "",
        },
      };
    } else if (tag === A11Y_REMOVE) {
      a11yDeltas[i] = { tag, id: { index: r.u32(), generation: r.u32() } };
    } else if (tag === A11Y_FOCUS_CHANGED) {
      a11yDeltas[i] = { tag, id: { index: r.u32(), generation: r.u32() } };
    } else {
      throw new Error(`Unknown HemoUI a11y delta tag: ${tag}`);
    }
  }

  const cmdCount = r.u32();
  const cmds = new Array(cmdCount);
  for (let i = 0; i < cmdCount; i++) {
    const tag = r.u8();
    switch (tag) {
      case CMD_SET_CURSOR:
        cmds[i] = { tag, window: r.u32(), cursor: r.u8() };
        break;
      case CMD_SET_CLIPBOARD:
        cmds[i] = { tag, text: r.str() };
        break;
      case CMD_SET_IME_AREA:
        cmds[i] = { tag, window: r.u32(), rect: r.rect() };
        break;
      case CMD_HTTP_REQUEST:
        cmds[i] = { tag, reqId: r.u64(), method: r.str(), url: r.str() };
        break;
      case CMD_SET_TIMER:
        cmds[i] = { tag, timerId: r.u64(), delayMs: Number(r.u64()) };
        break;
      case CMD_REQUEST_REDRAW:
        cmds[i] = { tag, window: r.u32() };
        break;
      case CMD_REGISTER_IMAGE_URI:
        cmds[i] = { tag, image: r.u32(), uri: r.str() };
        break;
      case CMD_REGISTER_IMAGE_RGBA: {
        const image = r.u32();
        const width = r.u32();
        const height = r.u32();
        const pixelLen = r.u32();
        if (width === 0 || height === 0) {
          throw new RangeError(`Invalid HemoUI image dimensions (${width}x${height})`);
        }
        if (width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
          throw new RangeError(`HemoUI image dimensions exceed limit (${width}x${height} > ${MAX_IMAGE_DIM})`);
        }
        const expected = width * height * 4;
        if (pixelLen > MAX_IMAGE_BYTES || pixelLen !== expected) {
          throw new RangeError(`HemoUI image pixelLen invalid (${pixelLen}, expected ${expected})`);
        }
        r.need(pixelLen);
        const pixels = r.bytes.slice(r.pos, r.pos + pixelLen);
        r.pos += pixelLen;
        cmds[i] = { tag, image, width, height, pixels };
        break;
      }
      case CMD_RELEASE_IMAGE:
        cmds[i] = { tag, image: r.u32() };
        break;
      default:
        throw new Error(`Unknown HemoUI host cmd tag: ${tag}`);
    }
  }

  if (r.remaining() !== 0) {
    throw new Error(`HemoUI frame packet has ${r.remaining()} trailing bytes`);
  }

  return { header, renderStrings, renderOps, a11yStrings, a11yDeltas, cmds };
}
