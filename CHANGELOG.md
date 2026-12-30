# Changelog

## v0.2.0 (2026-12-30)

Tested with **Blood `v0.0.28`**.

### Added
- **First-class typography in `hemoui_core` & `hemoui_web` (`caps: []`, zero steady-state allocs):** `StateSlot.with_font(size, weight)`, `StateSlot.with_mono(bool)`, `StyleRule.text(...)`, and `StyleRule.surface(...)` propagated through `RenderOp.DrawText`, binary wire protocol `HUIW`, `TextEngine.measure`, and both `WebGPURenderer` and `Canvas2DRenderer`.
- **Native widget polish in `hemoui_core`:**
  - Muted placeholder rendering and live focused vertical text caret (including during active IME preedit) on `TextInput`.
  - Native vertical and horizontal scrollbar thumbs emitted automatically by `ScrollView` when content overflows.
  - Automatic translucent modal backdrop scrim behind `blocks_input: true` overlays.
  - New `UiRuntime.surface` and `UiRuntime.spacer` layout primitives.
- **Studio-grade interactive Workbench demo (`examples/web_demo`):**
  - Responsive 2-column desktop + stacked `390px` mobile layout with `Workbench` and `Tokens` tabs.
  - Live Dark / Light `StyleSheet.update` hot-swap synchronized with the HTML host toolbar.
  - Interactive Inspector with reactive crimson progress meter, live layout/theme switches (`Compact rows`, `Dense list gap`, `Dark theme`), clickable retained list selection, and `Reset workbench`.
- **Synchronous resize repaint & `onFrame` hook in `HemoUiHost`:** eliminates blank-glyph intermediate frames on viewport resize.

## v0.1.0 (2026-12-30)

Tested with **Blood `v0.0.28`**.

### Added
- `packages/hemoui_core` (`caps: []`, zero FFI, VM-tested + `pkg/verify` + `@budget(max_heap_allocs: 0)`):
  - Retained generational `SlabArena` with `@derive(Copy, std.SoA)` layout arrays and dirty-subtree tracking.
  - Persistent `StyleSheet` arena with `base` / `hover` / `active` / `focus_visible` / `disabled` state slots (including `hover_color` and `hover_border`) and sRGB color blending.
  - 2-phase focus-first input router supporting L/M/R/X1/X2 mouse buttons, 2D wheel scroll, strict IME -> focused text input -> ancestor bubble -> global shortcut priority, Z-layered overlays with backdrop-dismiss, and multi-window `WindowId`s.
  - Semantic accessibility tree + `A11yDelta` emission (including content-hash text/value change detection, O(1) multi-pass baseline rewind, keyboard button activation, IME preedit display, and overlay `ALIGN_CENTER`/`ALIGN_END` placement) and flat `RenderList` / `HostEvent` / `HostCmd` host wire contract.
  - Blood-idiomatic inline scoped frame builder returning `@derive(Copy)` `Response` structs (zero stored closures, full lexical `needs` / `?` ergonomics).
- `packages/hemoui_web` (`caps: []`, zero FFI, VM-tested + `pkg/verify` + `@budget(max_heap_allocs: 0)` wire serialization):
  - Binary wire protocol v1 (`EventBatch` decode + `FramePacket` encode) with strict bounds, UTF-8, finite-float, and DoS limits.
  - Unified single-threaded `WebSession` host runtime with zero-lag inline reframe support, cursor command deduplication, and non-blocking `HttpDelivery` / timer inboxes.
  - Trap-safe `std.hot` opaque `u64` handle helpers (`box_alloc`, `box_take`, `box_put`, `box_drop`) with zero `std.Unsafe`.
  - Zero-dependency ES module browser runtime (`packages/hemoui_web/web/`): `Canvas2DRenderer` + `WebGPURenderer` (analytic WGSL SDF rounded-rect/border/shadow pipeline + Z-occluded text overlay + automatic fallback to Canvas2D), `DomA11yMirror` (live ARIA/semantic DOM + positioned IME input), `HemoUiHost` (linear-memory scratch management, trap discard/re-instantiation recovery, non-blocking `fetch` + `setTimeout` bridge), and zero-dep Node.js WASM E2E test suite.
- `examples/web_demo`:
  - Unified `hemoui_core` + `hemoui_web` application compiled to `wasm32-unknown-unknown --emit cdylib` (`157 KB`) with browser text measurement import (`env.hemoui_measure_text`), live GitHub Pages deployment, and local dev server (`serve.mjs`).
