# Changelog

## Unreleased

Tested with **Blood `v0.0.28`**.

### Added
- `packages/bloodui_core` (`caps: []`, zero FFI, VM-tested + `pkg/verify` + `@budget(max_heap_allocs: 0)`):
  - Retained generational `SlabArena` with `@derive(Copy, std.SoA)` layout arrays and dirty-subtree tracking.
  - Persistent `StyleSheet` arena with `base` / `hover` / `active` / `focus_visible` / `disabled` state slots (including `hover_color` and `hover_border`) and sRGB color blending.
  - 2-phase focus-first input router supporting L/M/R/X1/X2 mouse buttons, 2D wheel scroll, strict IME -> focused text input -> ancestor bubble -> global shortcut priority, Z-layered overlays with backdrop-dismiss, and multi-window `WindowId`s.
  - Semantic accessibility tree + `A11yDelta` emission (including content-hash text/value change detection, O(1) multi-pass baseline rewind, keyboard button activation, IME preedit display, and overlay `ALIGN_CENTER`/`ALIGN_END` placement) and flat `RenderList` / `HostEvent` / `HostCmd` host wire contract.
  - Blood-idiomatic inline scoped frame builder returning `@derive(Copy)` `Response` structs (zero stored closures, full lexical `needs` / `?` ergonomics).
- `packages/bloodui_web` (`caps: []`, zero FFI, VM-tested + `pkg/verify` + `@budget(max_heap_allocs: 0)` wire serialization):
  - Binary wire protocol v1 (`EventBatch` decode + `FramePacket` encode) with strict bounds, UTF-8, finite-float, and DoS limits.
  - Unified single-threaded `WebSession` host runtime with zero-lag inline reframe support, cursor command deduplication, and non-blocking `HttpDelivery` / timer inboxes.
  - Trap-safe `std.hot` opaque `u64` handle helpers (`box_alloc`, `box_take`, `box_put`, `box_drop`) with zero `std.Unsafe`.
  - Zero-dependency ES module browser runtime (`packages/bloodui_web/web/`): `Canvas2DRenderer` + `WebGPURenderer` (analytic WGSL SDF rounded-rect/border/shadow pipeline + Z-occluded text overlay + automatic fallback to Canvas2D), `DomA11yMirror` (live ARIA/semantic DOM + positioned IME input), `BloodUiHost` (linear-memory scratch management, trap discard/re-instantiation recovery, non-blocking `fetch` + `setTimeout` bridge), and zero-dep Node.js WASM E2E test suite.
- `examples/web_demo`:
  - Unified `bloodui_core` + `bloodui_web` application compiled to `wasm32-unknown-unknown --emit cdylib` (`159 KB`) with browser text measurement import (`env.bloodui_measure_text`) and local dev server (`serve.mjs`).
