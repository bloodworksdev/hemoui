// Zero-dependency Canvas2D and WebGPU renderers for HemoUI FramePackets.
// WebGPU uses an analytic SDF rounded-rect/border/shadow WGSL pipeline paired with
// a transparent Canvas2D text overlay (zero font-atlas bloat in .wasm) and falls back
// automatically to Canvas2DRenderer when WebGPU is unavailable or device.lost fires.

import {
  ALIGN_CENTER,
  ALIGN_END,
  OP_BACKDROP_BLUR,
  OP_DRAW_IMAGE,
  OP_DRAW_PATH,
  OP_DRAW_TEXT,
  OP_FILL_GRADIENT_RECT,
  OP_FILL_RECT,
  OP_POP_CLIP,
  OP_PUSH_CLIP,
  OP_SHADOW_RECT,
  OP_STROKE_RECT,
  OP_TOP_HIGHLIGHT,
  PATH_ARC,
  PATH_CLOSE,
  PATH_CUBIC_TO,
  PATH_LINE_TO,
  PATH_MOVE_TO,
  PATH_QUAD_TO,
} from "./hemoui-wire.js";

const DEFAULT_FONT_FAMILY =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const DEFAULT_MONO_FAMILY =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
const DEFAULT_FONT_SIZE = 14;

function rgbaCss(c) {
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${(c.a / 255).toFixed(4)})`;
}

function gradientEndpoints(x, y, w, h, angleDeg) {
  const rad = ((Number.isFinite(angleDeg) ? angleDeg : 180) * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const halfLen = (Math.abs(dx) * w + Math.abs(dy) * h) * 0.5;
  return {
    x0: cx - dx * halfLen,
    y0: cy - dy * halfLen,
    x1: cx + dx * halfLen,
    y1: cy + dy * halfLen,
    dx,
    dy,
    halfLen,
  };
}

function roundedRectPath(ctx, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, w * 0.5, h * 0.5));
  ctx.beginPath();
  if (r <= 0.001) {
    ctx.rect(x, y, w, h);
    return;
  }
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawTextOp(ctx, op, renderStrings, fontFamily, fallbackFontSize) {
  const text = renderStrings[op.textIndex] ?? "";
  if (!text) return;
  const { x, y, w, h } = op.rect;
  if (w <= 0 || h <= 0) return;

  const size = Number.isFinite(op.fontSize) && op.fontSize > 0 ? op.fontSize : fallbackFontSize;
  const weight = Number.isFinite(op.fontWeight) && op.fontWeight >= 100 ? op.fontWeight : 500;
  const family = op.mono ? DEFAULT_MONO_FAMILY : fontFamily;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  ctx.font = `${weight} ${size}px ${family}`;
  ctx.fillStyle = rgbaCss(op.color);
  ctx.textBaseline = "middle";

  let tx = x;
  if (op.align === ALIGN_CENTER) {
    ctx.textAlign = "center";
    tx = x + w * 0.5;
  } else if (op.align === ALIGN_END) {
    ctx.textAlign = "right";
    tx = x + w;
  } else {
    ctx.textAlign = "left";
    tx = x;
  }
  if (text.includes("\n")) {
    const lines = text.split("\n");
    const lineH = size * 1.4;
    for (let i = 0; i < lines.length; i++) {
      const ly = y + (i + 0.5) * lineH;
      if (ly - lineH * 0.5 > y + h) break;
      ctx.fillText(lines[i], tx, ly);
    }
  } else {
    ctx.fillText(text, tx, y + h * 0.5);
  }
  ctx.restore();
}

function drawPathOp(ctx, op) {
  if (!op || !op.rect) return;
  const { x, y, w, h } = op.rect;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !(w > 0 && Number.isFinite(w)) ||
    !(h > 0 && Number.isFinite(h)) ||
    !(op.viewW > 0 && Number.isFinite(op.viewW)) ||
    !(op.viewH > 0 && Number.isFinite(op.viewH))
  ) {
    return;
  }
  if (!Array.isArray(op.cmds) || op.cmds.length === 0) return;

  const scale = Math.min(w / op.viewW, h / op.viewH);
  if (!(scale > 0 && Number.isFinite(scale))) return;
  const ox = x + (w - op.viewW * scale) * 0.5;
  const oy = y + (h - op.viewH * scale) * 0.5;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);

  ctx.beginPath();
  for (let i = 0; i < op.cmds.length; i++) {
    const cmd = op.cmds[i];
    switch (cmd.tag) {
      case PATH_MOVE_TO:
        ctx.moveTo(cmd.x, cmd.y);
        break;
      case PATH_LINE_TO:
        ctx.lineTo(cmd.x, cmd.y);
        break;
      case PATH_QUAD_TO:
        ctx.quadraticCurveTo(cmd.cx, cmd.cy, cmd.x, cmd.y);
        break;
      case PATH_CUBIC_TO:
        ctx.bezierCurveTo(cmd.c1x, cmd.c1y, cmd.c2x, cmd.c2y, cmd.x, cmd.y);
        break;
      case PATH_ARC:
        if (cmd.r >= 0 && typeof ctx.arc === "function") {
          ctx.arc(cmd.cx, cmd.cy, cmd.r, cmd.startAngle, cmd.endAngle, Boolean(cmd.ccw));
        }
        break;
      case PATH_CLOSE:
        ctx.closePath();
        break;
      default:
        break;
    }
  }

  if (op.fillColor && op.fillColor.a > 0) {
    ctx.fillStyle = rgbaCss(op.fillColor);
    ctx.fill(op.fillEvenOdd ? "evenodd" : "nonzero");
  }
  if (
    op.strokeColor &&
    op.strokeColor.a > 0 &&
    Number.isFinite(op.strokeWidth) &&
    op.strokeWidth > 0
  ) {
    ctx.strokeStyle = rgbaCss(op.strokeColor);
    ctx.lineWidth = op.strokeWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
  }
  ctx.restore();
}

function drawImageOp(ctx, op, imageStore) {
  if (!op || !op.rect) return;
  const { x, y, w, h } = op.rect;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !(w > 0 && Number.isFinite(w)) ||
    !(h > 0 && Number.isFinite(h))
  ) {
    return;
  }
  if (!Number.isFinite(op.opacity) || op.opacity <= 0) return;

  const radius = Number.isFinite(op.radius) && op.radius > 0 ? op.radius : 0;
  ctx.save();
  roundedRectPath(ctx, x, y, w, h, radius);
  ctx.clip();
  ctx.globalAlpha = Math.max(0, Math.min(1, op.opacity));

  const entry = imageStore ? imageStore.get(op.image) : null;
  if (entry && entry.drawable && typeof ctx.drawImage === "function") {
    ctx.drawImage(entry.drawable, x, y, w, h);
  } else {
    ctx.fillStyle = "rgba(148, 163, 184, 0.16)";
    if (typeof ctx.fillRect === "function") {
      ctx.fillRect(x, y, w, h);
    } else {
      ctx.fill();
    }
  }
  ctx.restore();
}

function createRgbaDrawable(doc, width, height, rgbaBytes) {
  if (!(width > 0 && height > 0) || !rgbaBytes) return null;
  if (doc && typeof doc.createElement === "function") {
    try {
      const c = doc.createElement("canvas");
      c.width = width;
      c.height = height;
      const cctx = typeof c.getContext === "function" ? c.getContext("2d") : null;
      if (cctx && typeof cctx.putImageData === "function") {
        let imgData = null;
        if (typeof cctx.createImageData === "function") {
          imgData = cctx.createImageData(width, height);
          imgData.data.set(rgbaBytes);
        } else if (typeof ImageData === "function") {
          const clamped = rgbaBytes instanceof Uint8ClampedArray
            ? rgbaBytes
            : new Uint8ClampedArray(rgbaBytes);
          imgData = new ImageData(clamped, width, height);
        }
        if (imgData) {
          cctx.putImageData(imgData, 0, 0);
          return c;
        }
      }
    } catch {
      // Fall back to raw descriptor in headless/mock environments
    }
  }
  return { kind: "rgba", width, height, pixels: rgbaBytes };
}

export class Canvas2DRenderer {
  constructor(canvas, options = {}) {
    this.backendName = "canvas2d";
    this.canvas = canvas;
    this.doc = canvas?.ownerDocument ?? options.document ?? (typeof document !== "undefined" ? document : null);
    this.ctx = canvas.getContext("2d", { alpha: true });
    this.fontFamily = options.fontFamily ?? DEFAULT_FONT_FAMILY;
    this.fontSize = options.fontSize ?? DEFAULT_FONT_SIZE;
    this.reducedTransparency = Boolean(options.reducedTransparency ?? false);
    this.images = new Map();
    this._blurCanvas = null;
    this._blurCtx = null;
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
  }

  setReducedTransparency(val) {
    this.reducedTransparency = Boolean(val);
  }

  setImageRgba(imageId, width, height, rgbaBytes) {
    const drawable = createRgbaDrawable(this.doc, width, height, rgbaBytes);
    if (!drawable) {
      this.images.delete(imageId);
      return;
    }
    this.images.set(imageId, { drawable, width, height });
  }

  setImageDrawable(imageId, drawable) {
    if (!drawable) {
      this.images.delete(imageId);
      return;
    }
    this.images.set(imageId, { drawable });
  }

  removeImage(imageId) {
    this.images.delete(imageId);
  }

  exportImages() {
    return new Map(this.images);
  }

  importImages(map) {
    if (!map) return;
    for (const [id, entry] of map.entries()) {
      this.images.set(id, entry);
    }
  }

  resize(width, height, dpr) {
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    this.width = safeW;
    this.height = safeH;
    this.dpr = safeDpr;
    const pxW = Math.max(1, Math.round(safeW * safeDpr));
    const pxH = Math.max(1, Math.round(safeH * safeDpr));
    if (this.canvas.width !== pxW) this.canvas.width = pxW;
    if (this.canvas.height !== pxH) this.canvas.height = pxH;
    if (this.canvas.style) {
      this.canvas.style.width = `${safeW}px`;
      this.canvas.style.height = `${safeH}px`;
    }
  }

  measureText(text, fontSize = this.fontSize, mono = false, weight = 500) {
    if (!this.ctx) {
      return { w: text.length * fontSize * 0.6, h: fontSize * 1.4 };
    }
    const family = mono ? DEFAULT_MONO_FAMILY : this.fontFamily;
    const safeWeight = Number.isFinite(weight) && weight >= 100 ? weight : 500;
    this.ctx.save();
    this.ctx.font = `${safeWeight} ${fontSize}px ${family}`;
    const m = this.ctx.measureText(text);
    this.ctx.restore();
    return { w: m.width, h: fontSize * 1.4 };
  }

  render(packet) {
    const ctx = this.ctx;
    if (!ctx) return;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    let clipDepth = 0;
    const { renderOps, renderStrings } = packet;

    for (let i = 0; i < renderOps.length; i++) {
      const op = renderOps[i];
      switch (op.tag) {
        case OP_SHADOW_RECT: {
          const { x, y, w, h } = op.rect;
          if (w <= 0 || h <= 0) break;
          ctx.save();
          ctx.shadowColor = rgbaCss(op.color);
          ctx.shadowBlur = op.blur;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = op.offsetY;
          ctx.fillStyle = rgbaCss(op.color);
          roundedRectPath(ctx, x, y, w, h, op.radius);
          ctx.fill();
          ctx.restore();
          break;
        }
        case OP_FILL_RECT: {
          const { x, y, w, h } = op.rect;
          if (w <= 0 || h <= 0) break;
          ctx.fillStyle = rgbaCss(op.color);
          roundedRectPath(ctx, x, y, w, h, op.radius);
          ctx.fill();
          break;
        }
        case OP_FILL_GRADIENT_RECT: {
          const { x, y, w, h } = op.rect;
          if (w <= 0 || h <= 0) break;
          if (typeof ctx.createLinearGradient === "function") {
            const { x0, y0, x1, y1 } = gradientEndpoints(x, y, w, h, op.angleDeg);
            const grad = ctx.createLinearGradient(x0, y0, x1, y1);
            grad.addColorStop(0, rgbaCss(op.colorStart));
            grad.addColorStop(1, rgbaCss(op.colorEnd));
            ctx.fillStyle = grad;
          } else {
            ctx.fillStyle = rgbaCss(op.colorStart);
          }
          roundedRectPath(ctx, x, y, w, h, op.radius);
          ctx.fill();
          break;
        }
        case OP_TOP_HIGHLIGHT: {
          const { x, y, w, h } = op.rect;
          if (w <= 0 || h <= 0 || !op.color || op.color.a <= 0) break;
          const r = Math.max(0, Math.min(op.radius, w * 0.5, h * 0.5));
          ctx.save();
          roundedRectPath(ctx, x, y, w, h, r);
          ctx.clip();
          const hy = y + 0.5;
          ctx.beginPath();
          if (r > 0.5 && typeof ctx.arcTo === "function") {
            const ir = Math.max(0, r - 0.5);
            ctx.moveTo(x + 0.5, y + r);
            ctx.arcTo(x + 0.5, hy, x + r, hy, ir);
            ctx.lineTo(x + w - r, hy);
            ctx.arcTo(x + w - 0.5, hy, x + w - 0.5, y + r, ir);
          } else {
            ctx.moveTo(x, hy);
            ctx.lineTo(x + w, hy);
          }
          ctx.strokeStyle = rgbaCss(op.color);
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();
          break;
        }
        case OP_BACKDROP_BLUR: {
          const { x, y, w, h } = op.rect;
          if (w <= 0 || h <= 0) break;
          const tint = op.tint ?? { r: 6, g: 8, b: 14, a: 158 };
          if (!this.reducedTransparency && op.blur > 0.1 && typeof ctx.drawImage === "function" && this.doc) {
            if (!this._blurCanvas) {
              this._blurCanvas = this.doc.createElement("canvas");
              this._blurCtx = typeof this._blurCanvas.getContext === "function"
                ? this._blurCanvas.getContext("2d", { alpha: true })
                : null;
            }
            const dpr = this.dpr || 1;
            const pad = Math.ceil(op.blur * 2);
            const sx = Math.max(0, Math.round((x - pad) * dpr));
            const sy = Math.max(0, Math.round((y - pad) * dpr));
            const ex = Math.min(this.canvas.width, Math.round((x + w + pad) * dpr));
            const ey = Math.min(this.canvas.height, Math.round((y + h + pad) * dpr));
            const sw = ex - sx;
            const sh = ey - sy;
            if (
              this._blurCtx &&
              typeof this._blurCtx.drawImage === "function" &&
              sw > 0 &&
              sh > 0 &&
              this.canvas.width > 0 &&
              this.canvas.height > 0
            ) {
              if (this._blurCanvas.width < sw) this._blurCanvas.width = sw;
              if (this._blurCanvas.height < sh) this._blurCanvas.height = sh;
              const bctx = this._blurCtx;
              bctx.setTransform(1, 0, 0, 1, 0, 0);
              bctx.clearRect(0, 0, sw, sh);
              bctx.save();
              bctx.filter = `blur(${(op.blur * dpr).toFixed(2)}px)`;
              bctx.drawImage(this.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
              bctx.restore();

              ctx.save();
              roundedRectPath(ctx, x, y, w, h, op.radius);
              ctx.clip();
              ctx.drawImage(this._blurCanvas, 0, 0, sw, sh, sx / dpr, sy / dpr, sw / dpr, sh / dpr);
              if (tint.a > 0) {
                ctx.fillStyle = rgbaCss(tint);
                ctx.fill();
              }
              ctx.restore();
              break;
            }
          }
          const alpha = this.reducedTransparency ? Math.max(tint.a, 224) : tint.a;
          if (alpha > 0) {
            ctx.fillStyle = rgbaCss({ r: tint.r, g: tint.g, b: tint.b, a: alpha });
            roundedRectPath(ctx, x, y, w, h, op.radius);
            ctx.fill();
          }
          break;
        }
        case OP_STROKE_RECT: {
          const { x, y, w, h } = op.rect;
          if (w <= 0 || h <= 0 || op.width <= 0) break;
          const half = op.width * 0.5;
          ctx.strokeStyle = rgbaCss(op.color);
          ctx.lineWidth = op.width;
          roundedRectPath(
            ctx,
            x + half,
            y + half,
            Math.max(0, w - op.width),
            Math.max(0, h - op.width),
            Math.max(0, op.radius - half),
          );
          ctx.stroke();
          break;
        }
        case OP_PUSH_CLIP: {
          ctx.save();
          ctx.beginPath();
          ctx.rect(op.rect.x, op.rect.y, op.rect.w, op.rect.h);
          ctx.clip();
          clipDepth++;
          break;
        }
        case OP_POP_CLIP: {
          if (clipDepth > 0) {
            ctx.restore();
            clipDepth--;
          }
          break;
        }
        case OP_DRAW_TEXT: {
          drawTextOp(ctx, op, renderStrings, this.fontFamily, this.fontSize);
          break;
        }
        case OP_DRAW_PATH: {
          drawPathOp(ctx, op);
          break;
        }
        case OP_DRAW_IMAGE: {
          drawImageOp(ctx, op, this.images);
          break;
        }
        default:
          break;
      }
    }

    while (clipDepth > 0) {
      ctx.restore();
      clipDepth--;
    }
  }

  destroy() {
    this.ctx = null;
    this._blurCanvas = null;
    this._blurCtx = null;
    this.images.clear();
  }
}

const WEBGPU_SDF_WGSL = /* wgsl */ `
struct Globals {
  viewport: vec2<f32>,
  _pad: vec2<f32>,
};

struct Instance {
  rect: vec4<f32>,       // x, y, w, h (logical px)
  clip_rect: vec4<f32>,  // cx, cy, cw, ch (logical px)
  color: vec4<f32>,      // sRGB normalized RGBA (or gradient start)
  color2: vec4<f32>,     // sRGB normalized RGBA (gradient end)
  params: vec4<f32>,     // radius, stroke_width, blur, kind (0=fill, 1=stroke, 2=shadow, 3=gradient, 4=top_highlight)
  extra: vec4<f32>,      // grad_dir.x, grad_dir.y, grad_half_len, unused
};

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) local_px: vec2<f32>,
  @location(1) screen_px: vec2<f32>,
  @location(2) rect_size: vec2<f32>,
  @location(3) clip_rect: vec4<f32>,
  @location(4) color: vec4<f32>,
  @location(5) params: vec4<f32>,
  @location(6) color2: vec4<f32>,
  @location(7) extra: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u_globals: Globals;
@group(0) @binding(1) var<storage, read> instances: array<Instance>;

@vertex
fn vs_main(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VsOut {
  let inst = instances[iid];
  let is_shadow = inst.params.w > 1.5 && inst.params.w < 2.5;
  let expand = select(1.0, inst.params.z * 2.0 + 2.0, is_shadow);
  var uv = vec2<f32>(0.0, 0.0);
  if (vid == 1u || vid == 4u) { uv = vec2<f32>(1.0, 0.0); }
  else if (vid == 2u || vid == 3u) { uv = vec2<f32>(0.0, 1.0); }
  else if (vid == 5u) { uv = vec2<f32>(1.0, 1.0); }

  let px = vec2<f32>(
    inst.rect.x - expand + uv.x * (inst.rect.z + expand * 2.0),
    inst.rect.y - expand + uv.y * (inst.rect.w + expand * 2.0),
  );
  let ndc = vec2<f32>(
    (px.x / u_globals.viewport.x) * 2.0 - 1.0,
    1.0 - (px.y / u_globals.viewport.y) * 2.0,
  );

  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.local_px = px - inst.rect.xy;
  out.screen_px = px;
  out.rect_size = inst.rect.zw;
  out.clip_rect = inst.clip_rect;
  out.color = inst.color;
  out.params = inst.params;
  out.color2 = inst.color2;
  out.extra = inst.extra;
  return out;
}

fn sdf_rounded_box(p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
  let q = abs(p) - b + vec2<f32>(r, r);
  return min(max(q.x, q.y), 0.0) + length(max(q, vec2<f32>(0.0, 0.0))) - r;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  if (in.screen_px.x < in.clip_rect.x ||
      in.screen_px.y < in.clip_rect.y ||
      in.screen_px.x > in.clip_rect.x + in.clip_rect.z ||
      in.screen_px.y > in.clip_rect.y + in.clip_rect.w) {
    discard;
  }

  let half_size = in.rect_size * 0.5;
  let p = in.local_px - half_size;
  let radius = clamp(in.params.x, 0.0, min(half_size.x, half_size.y));
  let dist = sdf_rounded_box(p, half_size, radius);
  var alpha = 0.0;
  var col = in.color;

  if (in.params.w < 0.5) {
    // FillRect
    alpha = 1.0 - smoothstep(-0.5, 0.5, dist);
  } else if (in.params.w < 1.5) {
    // StrokeRect (inset)
    let sw = max(0.5, in.params.y);
    let outer = 1.0 - smoothstep(-0.5, 0.5, dist);
    let inner = 1.0 - smoothstep(-0.5, 0.5, dist + sw);
    alpha = clamp(outer - inner, 0.0, 1.0);
  } else if (in.params.w < 2.5) {
    // ShadowRect
    let blur = max(1.0, in.params.z);
    alpha = 1.0 - smoothstep(-blur * 0.5, blur, dist);
  } else if (in.params.w < 3.5) {
    // FillGradientRect
    let half_len = max(in.extra.z, 1e-4);
    let t = clamp(dot(p, in.extra.xy) / half_len * 0.5 + 0.5, 0.0, 1.0);
    col = mix(in.color, in.color2, t);
    alpha = 1.0 - smoothstep(-0.5, 0.5, dist);
  } else {
    // TopHighlight (masked strictly to top edge & top corners)
    let top_band = 1.0 - smoothstep(-half_size.y + max(radius, 1.0), -half_size.y + max(radius, 1.0) + 1.5, p.y);
    let dist_shifted = sdf_rounded_box(p - vec2<f32>(0.0, 1.0), half_size, radius);
    alpha = (1.0 - smoothstep(-0.5, 0.5, dist)) * smoothstep(-0.25, 0.5, dist_shifted) * top_band;
  }

  let final_a = col.a * alpha;
  if (final_a <= 0.001) {
    discard;
  }
  return vec4<f32>(col.rgb * final_a, final_a);
}
`;

const WEBGPU_BLIT_WGSL = /* wgsl */ `
struct BlitOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@group(0) @binding(0) var u_tex: texture_2d<f32>;
@group(0) @binding(1) var u_sampler: sampler;

@vertex
fn vs_blit(@builtin(vertex_index) vid: u32) -> BlitOut {
  var uv = vec2<f32>(0.0, 0.0);
  if (vid == 1u || vid == 4u) { uv = vec2<f32>(1.0, 0.0); }
  else if (vid == 2u || vid == 3u) { uv = vec2<f32>(0.0, 1.0); }
  else if (vid == 5u) { uv = vec2<f32>(1.0, 1.0); }
  var out: BlitOut;
  out.pos = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
  out.uv = uv;
  return out;
}

@fragment
fn fs_blit(in: BlitOut) -> @location(0) vec4<f32> {
  return textureSampleLevel(u_tex, u_sampler, in.uv, 0.0);
}
`;

const WEBGPU_BLUR_WGSL = /* wgsl */ `
struct Globals {
  viewport: vec2<f32>,
  _pad: vec2<f32>,
};

struct BlurOp {
  rect: vec4<f32>,
  clip_rect: vec4<f32>,
  params: vec4<f32>, // radius, blur_px, 0, 0
  tint: vec4<f32>,
};

struct BlurVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) local_px: vec2<f32>,
  @location(1) screen_px: vec2<f32>,
  @location(2) rect_size: vec2<f32>,
  @location(3) clip_rect: vec4<f32>,
  @location(4) params: vec4<f32>,
  @location(5) tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u_globals: Globals;
@group(0) @binding(1) var<storage, read> blurs: array<BlurOp>;
@group(0) @binding(2) var u_tex: texture_2d<f32>;
@group(0) @binding(3) var u_sampler: sampler;

@vertex
fn vs_blur(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> BlurVsOut {
  let op = blurs[iid];
  var uv = vec2<f32>(0.0, 0.0);
  if (vid == 1u || vid == 4u) { uv = vec2<f32>(1.0, 0.0); }
  else if (vid == 2u || vid == 3u) { uv = vec2<f32>(0.0, 1.0); }
  else if (vid == 5u) { uv = vec2<f32>(1.0, 1.0); }

  let px = vec2<f32>(
    op.rect.x + uv.x * op.rect.z,
    op.rect.y + uv.y * op.rect.w,
  );
  let ndc = vec2<f32>(
    (px.x / u_globals.viewport.x) * 2.0 - 1.0,
    1.0 - (px.y / u_globals.viewport.y) * 2.0,
  );

  var out: BlurVsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.local_px = px - op.rect.xy;
  out.screen_px = px;
  out.rect_size = op.rect.zw;
  out.clip_rect = op.clip_rect;
  out.params = op.params;
  out.tint = op.tint;
  return out;
}

fn sdf_rounded_box_blur(p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
  let q = abs(p) - b + vec2<f32>(r, r);
  return min(max(q.x, q.y), 0.0) + length(max(q, vec2<f32>(0.0, 0.0))) - r;
}

@fragment
fn fs_blur(in: BlurVsOut) -> @location(0) vec4<f32> {
  if (in.screen_px.x < in.clip_rect.x ||
      in.screen_px.y < in.clip_rect.y ||
      in.screen_px.x > in.clip_rect.x + in.clip_rect.z ||
      in.screen_px.y > in.clip_rect.y + in.clip_rect.w) {
    discard;
  }

  let half_size = in.rect_size * 0.5;
  let p = in.local_px - half_size;
  let radius = clamp(in.params.x, 0.0, min(half_size.x, half_size.y));
  let dist = sdf_rounded_box_blur(p, half_size, radius);
  let mask = 1.0 - smoothstep(-0.5, 0.5, dist);
  if (mask <= 0.001) {
    discard;
  }

  let vp = max(u_globals.viewport, vec2<f32>(1.0, 1.0));
  let uv = clamp(in.screen_px / vp, vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0));
  let step_uv = vec2<f32>(in.params.y / vp.x, in.params.y / vp.y) * 0.65;

  var acc = textureSampleLevel(u_tex, u_sampler, uv, 0.0) * 0.25;
  acc += textureSampleLevel(u_tex, u_sampler, clamp(uv + vec2<f32>( step_uv.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0) * 0.125;
  acc += textureSampleLevel(u_tex, u_sampler, clamp(uv + vec2<f32>(-step_uv.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0) * 0.125;
  acc += textureSampleLevel(u_tex, u_sampler, clamp(uv + vec2<f32>(0.0,  step_uv.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0) * 0.125;
  acc += textureSampleLevel(u_tex, u_sampler, clamp(uv + vec2<f32>(0.0, -step_uv.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0) * 0.125;
  acc += textureSampleLevel(u_tex, u_sampler, clamp(uv + vec2<f32>( step_uv.x,  step_uv.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0) * 0.0625;
  acc += textureSampleLevel(u_tex, u_sampler, clamp(uv + vec2<f32>(-step_uv.x,  step_uv.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0) * 0.0625;
  acc += textureSampleLevel(u_tex, u_sampler, clamp(uv + vec2<f32>( step_uv.x, -step_uv.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0) * 0.0625;
  acc += textureSampleLevel(u_tex, u_sampler, clamp(uv + vec2<f32>(-step_uv.x, -step_uv.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0) * 0.0625;

  let t = in.tint;
  let out_rgb = acc.rgb * (1.0 - t.a) + t.rgb * t.a;
  let out_a = acc.a * (1.0 - t.a) + t.a;
  return vec4<f32>(out_rgb * mask, out_a * mask);
}
`;

const FLOATS_PER_INSTANCE = 24;
const FLOATS_PER_BLUR = 16;

export class WebGPURenderer {
  constructor(canvas, textCanvas, gpuContext, device, format, pipeline, uniformBuf, options = {}) {
    this.backendName = "webgpu";
    this.canvas = canvas;
    this.textCanvas = textCanvas;
    this.doc = canvas?.ownerDocument ?? textCanvas?.ownerDocument ?? options.document ?? (typeof document !== "undefined" ? document : null);
    this.textCtx = textCanvas.getContext("2d", { alpha: true });
    this.gpuContext = gpuContext;
    this.device = device;
    this.format = format;
    this.pipeline = pipeline;
    this.uniformBuf = uniformBuf;
    this.blitPipeline = options.blitPipeline ?? null;
    this.blurPipeline = options.blurPipeline ?? null;
    this.sampler = options.sampler ?? null;
    this.reducedTransparency = Boolean(options.reducedTransparency ?? false);
    this._canGpuBlur = Boolean(
      this.blitPipeline &&
      this.blurPipeline &&
      this.sampler &&
      typeof this.device.createTexture === "function",
    );
    this.instanceCapacity = 256;
    this.instanceData = new Float32Array(this.instanceCapacity * FLOATS_PER_INSTANCE);
    this.instanceBuf = this._createInstanceBuffer(this.instanceCapacity);
    this.bindGroup = this._createBindGroup();
    this.blurCapacity = 8;
    this.blurData = new Float32Array(this.blurCapacity * FLOATS_PER_BLUR);
    this.blurBuf = null;
    this._sceneTexA = null;
    this._sceneTexB = null;
    this._sceneTexW = 0;
    this._sceneTexH = 0;
    this._textBlurCanvas = null;
    this._textBlurCtx = null;
    this.fontFamily = options.fontFamily ?? DEFAULT_FONT_FAMILY;
    this.fontSize = options.fontSize ?? DEFAULT_FONT_SIZE;
    this.images = new Map();
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.lost = false;

    if (device.lost && typeof device.lost.then === "function") {
      device.lost.then(() => {
        this.lost = true;
        if (typeof options.onDeviceLost === "function") {
          options.onDeviceLost();
        }
      });
    }
  }

  setReducedTransparency(val) {
    this.reducedTransparency = Boolean(val);
  }

  static async create(canvas, textCanvas, options = {}) {
    if (typeof navigator === "undefined" || !navigator.gpu) {
      return null;
    }
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    if (!device) return null;
    const gpuContext = canvas.getContext("webgpu");
    if (!gpuContext) return null;

    const format = navigator.gpu.getPreferredCanvasFormat();
    gpuContext.configure({
      device,
      format,
      alphaMode: "premultiplied",
    });

    const shaderModule = device.createShaderModule({ code: WEBGPU_SDF_WGSL });
    const pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: shaderModule, entryPoint: "vs_main" },
      fragment: {
        module: shaderModule,
        entryPoint: "fs_main",
        targets: [
          {
            format,
            blend: {
              color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
              alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
            },
          },
        ],
      },
      primitive: { topology: "triangle-list" },
    });

    const blitModule = device.createShaderModule({ code: WEBGPU_BLIT_WGSL });
    const blitPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: blitModule, entryPoint: "vs_blit" },
      fragment: {
        module: blitModule,
        entryPoint: "fs_blit",
        targets: [{ format }],
      },
      primitive: { topology: "triangle-list" },
    });

    const blurModule = device.createShaderModule({ code: WEBGPU_BLUR_WGSL });
    const blurPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: blurModule, entryPoint: "vs_blur" },
      fragment: {
        module: blurModule,
        entryPoint: "fs_blur",
        targets: [
          {
            format,
            blend: {
              color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
              alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
            },
          },
        ],
      },
      primitive: { topology: "triangle-list" },
    });

    const sampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
    });

    const uniformBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    return new WebGPURenderer(
      canvas,
      textCanvas,
      gpuContext,
      device,
      format,
      pipeline,
      uniformBuf,
      { ...options, blitPipeline, blurPipeline, sampler },
    );
  }

  _ensureBlurCapacity(count) {
    if (count > this.blurCapacity) {
      let nextCap = this.blurCapacity * 2;
      while (nextCap < count) nextCap *= 2;
      this.blurCapacity = nextCap;
      const nextData = new Float32Array(nextCap * FLOATS_PER_BLUR);
      nextData.set(this.blurData);
      this.blurData = nextData;
      this.blurBuf?.destroy();
      this.blurBuf = null;
    }
    if (!this.blurBuf) {
      this.blurBuf = this.device.createBuffer({
        size: this.blurCapacity * FLOATS_PER_BLUR * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    }
  }

  _ensureSceneTextures() {
    const pxW = Math.max(1, Math.round(this.width * this.dpr));
    const pxH = Math.max(1, Math.round(this.height * this.dpr));
    if (this._sceneTexA && this._sceneTexB && this._sceneTexW === pxW && this._sceneTexH === pxH) {
      return;
    }
    try {
      this._sceneTexA?.destroy();
      this._sceneTexB?.destroy();
    } catch {
      // Ignore texture cleanup errors
    }
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    this._sceneTexA = this.device.createTexture({
      size: { width: pxW, height: pxH },
      format: this.format,
      usage,
    });
    this._sceneTexB = this.device.createTexture({
      size: { width: pxW, height: pxH },
      format: this.format,
      usage,
    });
    this._sceneTexW = pxW;
    this._sceneTexH = pxH;
  }

  _createInstanceBuffer(cap) {
    return this.device.createBuffer({
      size: cap * FLOATS_PER_INSTANCE * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  _createBindGroup() {
    return this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.instanceBuf } },
      ],
    });
  }

  _ensureCapacity(count) {
    if (count <= this.instanceCapacity) return;
    let nextCap = this.instanceCapacity * 2;
    while (nextCap < count) nextCap *= 2;
    this.instanceCapacity = nextCap;
    const nextData = new Float32Array(nextCap * FLOATS_PER_INSTANCE);
    nextData.set(this.instanceData);
    this.instanceData = nextData;
    this.instanceBuf.destroy();
    this.instanceBuf = this._createInstanceBuffer(nextCap);
    this.bindGroup = this._createBindGroup();
  }

  resize(width, height, dpr) {
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    this.width = safeW;
    this.height = safeH;
    this.dpr = safeDpr;
    const pxW = Math.max(1, Math.round(safeW * safeDpr));
    const pxH = Math.max(1, Math.round(safeH * safeDpr));

    for (const c of [this.canvas, this.textCanvas]) {
      if (c.width !== pxW) c.width = pxW;
      if (c.height !== pxH) c.height = pxH;
      if (c.style) {
        c.style.width = `${safeW}px`;
        c.style.height = `${safeH}px`;
      }
    }
  }

  setImageRgba(imageId, width, height, rgbaBytes) {
    const drawable = createRgbaDrawable(this.doc, width, height, rgbaBytes);
    if (!drawable) {
      this.images.delete(imageId);
      return;
    }
    this.images.set(imageId, { drawable, width, height });
  }

  setImageDrawable(imageId, drawable) {
    if (!drawable) {
      this.images.delete(imageId);
      return;
    }
    this.images.set(imageId, { drawable });
  }

  removeImage(imageId) {
    this.images.delete(imageId);
  }

  exportImages() {
    return new Map(this.images);
  }

  importImages(map) {
    if (!map) return;
    for (const [id, entry] of map.entries()) {
      this.images.set(id, entry);
    }
  }

  measureText(text, fontSize = this.fontSize, mono = false, weight = 500) {
    if (!this.textCtx) {
      return { w: text.length * fontSize * 0.6, h: fontSize * 1.4 };
    }
    const family = mono ? DEFAULT_MONO_FAMILY : this.fontFamily;
    const safeWeight = Number.isFinite(weight) && weight >= 100 ? weight : 500;
    this.textCtx.save();
    this.textCtx.font = `${safeWeight} ${fontSize}px ${family}`;
    const m = this.textCtx.measureText(text);
    this.textCtx.restore();
    return { w: m.width, h: fontSize * 1.4 };
  }

  render(packet) {
    if (this.lost) return;
    const { renderOps, renderStrings } = packet;

    const clipStack = [{ x: 0, y: 0, w: this.width, h: this.height }];
    let instanceCount = 0;
    let blurCount = 0;
    const batches = [];
    let currentSdfBatch = null;

    const textCtx = this.textCtx;
    if (textCtx) {
      textCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      textCtx.clearRect(0, 0, this.width, this.height);
    }
    let textClipDepth = 0;

    const pushInstance = (
      rect,
      color,
      radius,
      strokeW,
      blur,
      kind,
      color2 = color,
      extraX = 0,
      extraY = 0,
      extraZ = 1,
    ) => {
      this._ensureCapacity(instanceCount + 1);
      const clip = clipStack[clipStack.length - 1];
      const base = instanceCount * FLOATS_PER_INSTANCE;
      const d = this.instanceData;
      d[base + 0] = rect.x;
      d[base + 1] = rect.y;
      d[base + 2] = rect.w;
      d[base + 3] = rect.h;
      d[base + 4] = clip.x;
      d[base + 5] = clip.y;
      d[base + 6] = clip.w;
      d[base + 7] = clip.h;
      d[base + 8] = color.r / 255;
      d[base + 9] = color.g / 255;
      d[base + 10] = color.b / 255;
      d[base + 11] = color.a / 255;
      d[base + 12] = color2.r / 255;
      d[base + 13] = color2.g / 255;
      d[base + 14] = color2.b / 255;
      d[base + 15] = color2.a / 255;
      d[base + 16] = radius;
      d[base + 17] = strokeW;
      d[base + 18] = blur;
      d[base + 19] = kind;
      d[base + 20] = extraX;
      d[base + 21] = extraY;
      d[base + 22] = extraZ;
      d[base + 23] = 0;
      if (!currentSdfBatch) {
        currentSdfBatch = { kind: "sdf", firstInstance: instanceCount, count: 1 };
        batches.push(currentSdfBatch);
      } else {
        currentSdfBatch.count++;
      }
      instanceCount++;
    };

    const punchTextMask = (rect, radius, a0, a1, angleDeg) => {
      if (!textCtx || (a0 <= 0 && a1 <= 0) || rect.w <= 0 || rect.h <= 0) return;
      textCtx.save();
      textCtx.globalCompositeOperation = "destination-out";
      if (a0 === a1 || typeof textCtx.createLinearGradient !== "function") {
        textCtx.globalAlpha = Math.min(a0, a1) / 255;
        textCtx.fillStyle = "#000";
      } else {
        const { x0, y0, x1, y1 } = gradientEndpoints(rect.x, rect.y, rect.w, rect.h, angleDeg);
        const grad = textCtx.createLinearGradient(x0, y0, x1, y1);
        grad.addColorStop(0, `rgba(0, 0, 0, ${(a0 / 255).toFixed(4)})`);
        grad.addColorStop(1, `rgba(0, 0, 0, ${(a1 / 255).toFixed(4)})`);
        textCtx.fillStyle = grad;
      }
      roundedRectPath(textCtx, rect.x, rect.y, rect.w, rect.h, radius);
      textCtx.fill();
      textCtx.restore();
    };

    for (let i = 0; i < renderOps.length; i++) {
      const op = renderOps[i];
      switch (op.tag) {
        case OP_SHADOW_RECT:
          pushInstance(
            { x: op.rect.x, y: op.rect.y + op.offsetY, w: op.rect.w, h: op.rect.h },
            op.color,
            op.radius,
            0,
            op.blur,
            2,
          );
          break;
        case OP_FILL_RECT:
          pushInstance(op.rect, op.color, op.radius, 0, 0, 0);
          punchTextMask(op.rect, op.radius, op.color.a, op.color.a, 180);
          break;
        case OP_FILL_GRADIENT_RECT: {
          const { dx, dy, halfLen } = gradientEndpoints(
            op.rect.x,
            op.rect.y,
            op.rect.w,
            op.rect.h,
            op.angleDeg,
          );
          pushInstance(
            op.rect,
            op.colorStart,
            op.radius,
            0,
            0,
            3,
            op.colorEnd,
            dx,
            dy,
            halfLen,
          );
          punchTextMask(op.rect, op.radius, op.colorStart.a, op.colorEnd.a, op.angleDeg);
          break;
        }
        case OP_TOP_HIGHLIGHT:
          if (op.color && op.color.a > 0) {
            pushInstance(op.rect, op.color, op.radius, 1, 0, 4);
          }
          break;
        case OP_BACKDROP_BLUR: {
          const { x, y, w, h } = op.rect;
          if (w <= 0 || h <= 0) break;
          const tint = op.tint ?? { r: 6, g: 8, b: 14, a: 158 };
          if (!this.reducedTransparency && op.blur > 0.1 && this._canGpuBlur) {
            this._ensureBlurCapacity(blurCount + 1);
            const clip = clipStack[clipStack.length - 1];
            const bBase = blurCount * FLOATS_PER_BLUR;
            const bd = this.blurData;
            bd[bBase + 0] = x;
            bd[bBase + 1] = y;
            bd[bBase + 2] = w;
            bd[bBase + 3] = h;
            bd[bBase + 4] = clip.x;
            bd[bBase + 5] = clip.y;
            bd[bBase + 6] = clip.w;
            bd[bBase + 7] = clip.h;
            bd[bBase + 8] = op.radius;
            bd[bBase + 9] = op.blur;
            bd[bBase + 10] = 0;
            bd[bBase + 11] = 0;
            bd[bBase + 12] = tint.r / 255;
            bd[bBase + 13] = tint.g / 255;
            bd[bBase + 14] = tint.b / 255;
            bd[bBase + 15] = tint.a / 255;
            currentSdfBatch = null;
            batches.push({ kind: "blur", blurIndex: blurCount });
            blurCount++;
          } else {
            const alpha = this.reducedTransparency ? Math.max(tint.a, 224) : tint.a;
            if (alpha > 0) {
              const solidTint = { r: tint.r, g: tint.g, b: tint.b, a: alpha };
              pushInstance(op.rect, solidTint, op.radius, 0, 0, 0);
              punchTextMask(op.rect, op.radius, alpha, alpha, 180);
            }
            break;
          }

          // Blur underlying textCanvas and tint ONLY existing text pixels via source-atop
          if (textCtx && typeof textCtx.drawImage === "function" && this.doc) {
            if (!this._textBlurCanvas) {
              this._textBlurCanvas = this.doc.createElement("canvas");
              this._textBlurCtx = typeof this._textBlurCanvas.getContext === "function"
                ? this._textBlurCanvas.getContext("2d", { alpha: true })
                : null;
            }
            const dpr = this.dpr || 1;
            const pad = Math.ceil(op.blur * 2);
            const sx = Math.max(0, Math.round((x - pad) * dpr));
            const sy = Math.max(0, Math.round((y - pad) * dpr));
            const ex = Math.min(this.textCanvas.width, Math.round((x + w + pad) * dpr));
            const ey = Math.min(this.textCanvas.height, Math.round((y + h + pad) * dpr));
            const sw = ex - sx;
            const sh = ey - sy;
            if (
              this._textBlurCtx &&
              typeof this._textBlurCtx.drawImage === "function" &&
              typeof this._textBlurCtx.fillRect === "function" &&
              sw > 0 &&
              sh > 0 &&
              this.textCanvas.width > 0 &&
              this.textCanvas.height > 0
            ) {
              if (this._textBlurCanvas.width < sw) this._textBlurCanvas.width = sw;
              if (this._textBlurCanvas.height < sh) this._textBlurCanvas.height = sh;
              const tb = this._textBlurCtx;
              tb.setTransform(1, 0, 0, 1, 0, 0);
              tb.clearRect(0, 0, sw, sh);
              tb.save();
              tb.filter = `blur(${(op.blur * dpr).toFixed(2)}px)`;
              tb.drawImage(this.textCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
              tb.restore();
              if (tint.a > 0) {
                tb.save();
                tb.globalCompositeOperation = "source-atop";
                tb.fillStyle = rgbaCss(tint);
                tb.fillRect(0, 0, sw, sh);
                tb.restore();
              }

              textCtx.save();
              roundedRectPath(textCtx, x, y, w, h, op.radius);
              textCtx.clip();
              textCtx.clearRect(x, y, w, h);
              textCtx.drawImage(this._textBlurCanvas, 0, 0, sw, sh, sx / dpr, sy / dpr, sw / dpr, sh / dpr);
              textCtx.restore();
            }
          }
          break;
        }
        case OP_STROKE_RECT:
          pushInstance(op.rect, op.color, op.radius, op.width, 0, 1);
          break;
        case OP_PUSH_CLIP: {
          const prev = clipStack[clipStack.length - 1];
          const x0 = Math.max(prev.x, op.rect.x);
          const y0 = Math.max(prev.y, op.rect.y);
          const x1 = Math.min(prev.x + prev.w, op.rect.x + op.rect.w);
          const y1 = Math.min(prev.y + prev.h, op.rect.y + op.rect.h);
          clipStack.push({ x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) });
          if (textCtx) {
            textCtx.save();
            textCtx.beginPath();
            textCtx.rect(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
            textCtx.clip();
            textClipDepth++;
          }
          break;
        }
        case OP_POP_CLIP:
          if (clipStack.length > 1) clipStack.pop();
          if (textCtx && textClipDepth > 0) {
            textCtx.restore();
            textClipDepth--;
          }
          break;
        case OP_DRAW_TEXT:
          if (textCtx) {
            drawTextOp(textCtx, op, renderStrings, this.fontFamily, this.fontSize);
          }
          break;
        case OP_DRAW_PATH:
          if (textCtx) {
            drawPathOp(textCtx, op);
          }
          break;
        case OP_DRAW_IMAGE:
          if (textCtx) {
            drawImageOp(textCtx, op, this.images);
          }
          break;
        default:
          break;
      }
    }

    if (textCtx) {
      while (textClipDepth > 0) {
        textCtx.restore();
        textClipDepth--;
      }
    }

    // Single upload before createCommandEncoder (never overwrite buffers mid-command-buffer)
    this.device.queue.writeBuffer(
      this.uniformBuf,
      0,
      new Float32Array([this.width, this.height, 0, 0]),
    );
    if (instanceCount > 0) {
      this.device.queue.writeBuffer(
        this.instanceBuf,
        0,
        this.instanceData,
        0,
        instanceCount * FLOATS_PER_INSTANCE,
      );
    }
    if (blurCount > 0 && this.blurBuf) {
      this.device.queue.writeBuffer(
        this.blurBuf,
        0,
        this.blurData,
        0,
        blurCount * FLOATS_PER_BLUR,
      );
    }

    const encoder = this.device.createCommandEncoder();
    const swapView = this.gpuContext.getCurrentTexture().createView();

    if (blurCount === 0 || !this._canGpuBlur) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: swapView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      if (instanceCount > 0) {
        pass.setPipeline(this.pipeline);
        pass.setBindGroup(0, this.bindGroup);
        pass.draw(6, instanceCount, 0, 0);
      }
      pass.end();
    } else {
      this._ensureSceneTextures();
      let activeTex = this._sceneTexA;
      let altTex = this._sceneTexB;
      let activeHasContent = false;

      for (let bi = 0; bi < batches.length; bi++) {
        const b = batches[bi];
        if (b.kind === "sdf") {
          const pass = encoder.beginRenderPass({
            colorAttachments: [
              {
                view: activeTex.createView(),
                clearValue: { r: 0, g: 0, b: 0, a: 0 },
                loadOp: activeHasContent ? "load" : "clear",
                storeOp: "store",
              },
            ],
          });
          pass.setPipeline(this.pipeline);
          pass.setBindGroup(0, this.bindGroup);
          pass.draw(6, b.count, 0, b.firstInstance);
          pass.end();
          activeHasContent = true;
        } else if (b.kind === "blur") {
          if (!activeHasContent) {
            const clearPass = encoder.beginRenderPass({
              colorAttachments: [
                {
                  view: activeTex.createView(),
                  clearValue: { r: 0, g: 0, b: 0, a: 0 },
                  loadOp: "clear",
                  storeOp: "store",
                },
              ],
            });
            clearPass.end();
          }
          const srcView = activeTex.createView();
          const dstView = altTex.createView();
          const pass = encoder.beginRenderPass({
            colorAttachments: [
              {
                view: dstView,
                clearValue: { r: 0, g: 0, b: 0, a: 0 },
                loadOp: "clear",
                storeOp: "store",
              },
            ],
          });
          if (activeHasContent) {
            const blitBg = this.device.createBindGroup({
              layout: this.blitPipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: srcView },
                { binding: 1, resource: this.sampler },
              ],
            });
            pass.setPipeline(this.blitPipeline);
            pass.setBindGroup(0, blitBg);
            pass.draw(6, 1, 0, 0);
          }
          const blurBg = this.device.createBindGroup({
            layout: this.blurPipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: this.uniformBuf } },
              { binding: 1, resource: { buffer: this.blurBuf } },
              { binding: 2, resource: srcView },
              { binding: 3, resource: this.sampler },
            ],
          });
          pass.setPipeline(this.blurPipeline);
          pass.setBindGroup(0, blurBg);
          pass.draw(6, 1, 0, b.blurIndex);
          pass.end();

          const tmp = activeTex;
          activeTex = altTex;
          altTex = tmp;
          activeHasContent = true;
        }
      }

      const finalPass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: swapView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      if (activeHasContent) {
        const finalBlitBg = this.device.createBindGroup({
          layout: this.blitPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: activeTex.createView() },
            { binding: 1, resource: this.sampler },
          ],
        });
        finalPass.setPipeline(this.blitPipeline);
        finalPass.setBindGroup(0, finalBlitBg);
        finalPass.draw(6, 1, 0, 0);
      }
      finalPass.end();
    }

    this.device.queue.submit([encoder.finish()]);
  }

  destroy() {
    this.lost = true;
    this.images.clear();
    this._textBlurCanvas = null;
    this._textBlurCtx = null;
    try {
      this._sceneTexA?.destroy();
      this._sceneTexB?.destroy();
      this.blurBuf?.destroy();
      this.instanceBuf?.destroy();
      this.uniformBuf?.destroy();
    } catch {
      // Ignore cleanup errors on already-lost GPU devices
    }
  }
}

export async function createRenderer(container, options = {}) {
  const mode = options.backend ?? "auto";
  const doc = options.document ?? container.ownerDocument;
  const surfaceCanvas = doc.createElement("canvas");
  surfaceCanvas.style.position = "absolute";
  surfaceCanvas.style.inset = "0";
  surfaceCanvas.style.display = "block";
  surfaceCanvas.setAttribute("aria-hidden", "true");
  container.appendChild(surfaceCanvas);

  if (mode === "webgpu" || mode === "auto") {
    const textCanvas = doc.createElement("canvas");
    textCanvas.style.position = "absolute";
    textCanvas.style.inset = "0";
    textCanvas.style.display = "block";
    textCanvas.style.pointerEvents = "none";
    textCanvas.setAttribute("aria-hidden", "true");

    try {
      const gpuRenderer = await WebGPURenderer.create(surfaceCanvas, textCanvas, options);
      if (gpuRenderer) {
        container.appendChild(textCanvas);
        return { renderer: gpuRenderer, surfaceCanvas, textCanvas };
      }
    } catch {
      // Fall through cleanly to Canvas2D
    }
  }

  const canvas2d = new Canvas2DRenderer(surfaceCanvas, options);
  return { renderer: canvas2d, surfaceCanvas, textCanvas: null };
}
