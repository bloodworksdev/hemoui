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

## Design Highlights

- **Pure Core (`caps: []`, zero FFI):** All UI tree retention, layout, styling, focus/input routing, accessibility semantics, and render-list emission run deterministically under `blood test --engine vm` and `pkg/verify`, with zero steady-state heap allocations verified by `@budget(max_heap_allocs: 0)`.
- **Blood-Idiomatic Inline Builder:** Widgets build inside scoped frames and return `@derive(Copy)` `Response` values (`clicked`, `right_clicked`, `middle_clicked`, `hovered`, `changed`, `submitted`), avoiding Blood's `second_class_closure` and callback `needs` limitations while keeping a fully retained arena underneath.
- **One Host Wire Contract:** Desktop, Web/WASM, TUI, and Mobile hosts consume the same flat `RenderList` / `HostCmd` / `A11yDelta` buffers and feed back `HostEvent`s (including non-blocking `HostCmd.HttpRequest` -> `HostEvent.HttpResponse` for single-threaded `wasm32`).

## Building & Verifying

```sh
blood check
blood test
blood test --engine vm bloodui_core
blood lint
```

## Roadmap

Tracked publicly on the [bloodworksdev Roadmap](https://github.com/orgs/bloodworksdev/projects/1):

- `[UI-01]` (`packages/bloodui_core`): Pure-Blood retained UI core (`caps: []`, zero FFI)
- `[UI-02]` (`packages/bloodui_web`): WebAssembly (`wasm32`) host with Canvas2D/WebGPU, DOM a11y mirror, and non-blocking `fetch` bridge
- `[UI-03]` (`packages/bloodui_desktop`): Zero-friction Desktop host (Tier 0 CPU blit + Tier 1 OS GPU: D3D11/Metal/Vulkan)
- `[UI-04]` (`packages/bloodui_kit`, `packages/bloodui_tui`): Composable widget kit, pure-Blood TUI backend, and Mobile `staticlib` ABI readiness

## License

[MIT](LICENSE)
