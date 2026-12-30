# Changelog

## Unreleased

Tested with **Blood `v0.0.28`**.

### Added
- `packages/bloodui_core` (`caps: []`, zero FFI, VM-tested + `pkg/verify` + `@budget(max_heap_allocs: 0)`):
  - Retained generational `SlabArena` with `@derive(Copy, std.SoA)` layout arrays and dirty-subtree tracking.
  - Persistent `StyleSheet` arena with `base` / `hover` / `active` / `focus_visible` / `disabled` state slots (including `hover_color` and `hover_border`) and sRGB color blending.
  - 2-phase focus-first input router supporting L/M/R/X1/X2 mouse buttons, 2D wheel scroll, strict IME -> focused text input -> ancestor bubble -> global shortcut priority, Z-layered overlays with backdrop-dismiss, and multi-window `WindowId`s.
  - Semantic accessibility tree + `A11yDelta` emission and flat `RenderList` / `HostEvent` / `HostCmd` host wire contract.
  - Blood-idiomatic inline scoped frame builder returning `@derive(Copy)` `Response` structs (zero stored closures, full lexical `needs` / `?` ergonomics).
