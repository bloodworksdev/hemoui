# bloodui

Next-generation pure-core UI foundation for the [Blood](https://github.com/anomalyco/blood) programming language (MIT), designed for zero-friction parity across **Desktop (Windows, macOS, Linux)**, **Web/WASM**, **TUI**, and **Mobile**.

## Compatibility

| Package Tag | Tested Blood Toolchain | Platforms |
|---|---|---|
| `Unreleased` (`main`) | `0.0.28` | Windows x86_64, Linux, macOS, WebAssembly (`wasm32`) |

> **Pre-alpha notice:** Blood is in `0.x` pre-alpha and breaks frequently before `1.0`. Every `bloodui` release pins and verifies against a specific Blood toolchain version.

## Workspace Architecture & Capabilities

| Package | Role | `caps` | FFI |
|---|---|---|---|
| `packages/bloodui_core` | Retained generational `SlabArena` + SoA layout arrays, persistent `StyleSheet` (`base`/`hover`/`active`/`focus_visible`/`disabled` incl. `hover_color` & `hover_border`), 2-phase focus-first input router (L/M/R/X1/X2 mouse, 2D scroll, IME priority), semantic accessibility tree + `A11yDelta`, flat `RenderList`/`HostEvent`/`HostCmd` contract, and inline scoped builder | `[]` | None (`blood test --engine vm`) |
| `packages/bloodui_web` | Binary wire protocol v1 codec (`EventBatch` / `FramePacket`), unified single-threaded `WebSession` host runtime, trap-safe `std.hot` opaque handle helpers, and zero-dependency ES module browser runtime (`web/`: Canvas2D + WebGPU SDF renderer with automatic fallback, DOM a11y + IME mirror, non-blocking `fetch` / `setTimeout` bridge) | `[]` | None (`blood test --engine vm`) |
| `examples/web_demo` | Unified app model compiled to `wasm32-unknown-unknown --emit cdylib` (`ui_init`, `ui_push_events`, `ui_step`, `ui_output_len`, `ui_read_output`, `ui_drop`) with browser `Canvas2D.measureText` import and live demo server | `[]` | `wasm32` `@export` + `bloodui_measure_text` |

## Design Highlights

- **Pure Core & Pure Web Codec (`caps: []`, zero FFI):** All UI tree retention, layout, styling, focus/input routing, accessibility semantics, render-list emission, and binary wire framing run deterministically under `blood test --engine vm` and `pkg/verify`, with zero steady-state heap allocations verified by `@budget(max_heap_allocs: 0)`.
- **Blood-Idiomatic Inline Builder:** Widgets build inside scoped frames and return `@derive(Copy)` `Response` values (`clicked`, `right_clicked`, `middle_clicked`, `hovered`, `changed`, `submitted`), avoiding Blood's `second_class_closure` and callback `needs` limitations while keeping a fully retained arena underneath.
- **One Host Wire Contract & Trap-Safe WebAssembly:** Desktop, Web/WASM, TUI, and Mobile hosts consume the same flat `RenderList` / `HostCmd` / `A11yDelta` contract and feed back `HostEvent`s (including non-blocking `HostCmd.HttpRequest` -> `HostEvent.HttpResponse` over browser `fetch`, avoiding `PoolTasks` single-thread deadlocks). On any Wasm trap, `BloodUiHost` discards the poisoned instance and cleanly re-instantiates a fresh module with full DOM a11y resync.

## Building & Verifying

```sh
blood check
blood test
blood test --engine vm
blood lint
blood build web_demo --release --target wasm32-unknown-unknown --emit cdylib -o examples/web_demo/dist/web_demo.wasm
node --test packages/bloodui_web/web/tests/host-e2e.test.mjs
```

Run the interactive browser demo locally:

```sh
node examples/web_demo/serve.mjs
# Open http://127.0.0.1:4173/examples/web_demo/index.html
```

## Roadmap

Tracked publicly on the [bloodworksdev Roadmap](https://github.com/orgs/bloodworksdev/projects/1):

- `[UI-01]` (`packages/bloodui_core`): Pure-Blood retained UI core (`caps: []`, zero FFI) — *Done*
- `[UI-02]` (`packages/bloodui_web`, `examples/web_demo`): WebAssembly (`wasm32`) host with Canvas2D/WebGPU, DOM a11y mirror, and non-blocking `fetch` bridge — *Done*
- `[UI-03]` (`packages/bloodui_desktop`): Zero-friction Desktop host (Tier 0 CPU blit + Tier 1 OS GPU: D3D11/Metal/Vulkan)
- `[UI-04]` (`packages/bloodui_kit`, `packages/bloodui_tui`): Composable widget kit, pure-Blood TUI backend, and Mobile `staticlib` ABI readiness

## License

[MIT](LICENSE)
