# hemoui

[![Written in Blood](https://img.shields.io/badge/Blood-0.0.28-dc2626)](https://github.com/anomalyco/blood)
[![CI](https://github.com/bloodworksdev/hemoui/actions/workflows/ci.yml/badge.svg)](https://github.com/bloodworksdev/hemoui/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-WebAssembly%20216%20KB-e11d48)](https://bloodworksdev.github.io/hemoui/)
[![Release](https://img.shields.io/github/v/release/bloodworksdev/hemoui)](https://github.com/bloodworksdev/hemoui/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![BloodPkg](https://bloodpkg.org/badge/bloodworksdev/hemoui.svg)](https://bloodpkg.org/pkg/bloodworksdev/hemoui/)

Pure-core UI foundation written in [Blood](https://github.com/anomalyco/blood) (`v0.0.28`, MIT), built for zero-friction parity across **WebAssembly (WebGPU / Canvas2D)**, **Desktop (Windows, macOS, Linux)**, **TUI**, and **Mobile**.

**[Try the Live WebAssembly Workbench in your browser ->](https://bloodworksdev.github.io/hemoui/)** (`216 KB` pure-Blood `.wasm` featuring WebGPU SDF + Canvas2D fallback, typography scale & monospace, live Dark/Light `StyleSheet` hot-swap, interactive switches & progress meter, native 2D scrollbars, focused caret + IME, modal scrim, DOM accessibility mirror, trap recovery, and non-blocking `fetch`).

[![HemoUI Live WebAssembly Demo](docs/assets/hemoui-web-demo.png)](https://bloodworksdev.github.io/hemoui/)

*(Note: GitHub's language bar displays `JavaScript` because GitHub Linguist does not yet classify `.blood` source files; the UI core, layout engine, style arena, input router, accessibility tree, and binary wire codec are 100% pure Blood with `caps: []` and zero FFI.)*

## Inline Scoped Blood API

HemoUI uses a retained generational `SlabArena` under the hood while exposing an inline scoped builder — returning `@derive(Copy)` `Response` values so event logic runs directly in your lexical scope (no stored closures, full `needs { ... }` and `?` support):

```blood
let _ = hemoui_core.UiRuntime.row(mut rt, 20u64, styles.toolbar, row_spec) { mut r =>
    let btn = hemoui_core.UiRuntime.button(mut r, 21u64, "Count (+1 / R-1)", styles.primary_btn, btn_spec, false)
    if btn.clicked {
        count = count + 1
    }
    if btn.right_clicked {
        count = count - 1
    }

    let fetch_btn = hemoui_core.UiRuntime.button(mut r, 22u64, "Fetch API", styles.secondary_btn, btn_spec, false)
    if fetch_btn.clicked {
        let _ = hemoui_web.WebSession.fetch(mut session, "GET", "/api/status")
    }
}?
```

## Quick Install (Blood Packages)

```sh
# Pure retained UI core (caps: [], zero FFI, VM-testable)
blood pkg add github:bloodworksdev/hemoui@v0.2.0 --path packages/hemoui_core

# Binary wire codec + single-threaded WebAssembly host runtime (caps: [], zero FFI)
blood pkg add github:bloodworksdev/hemoui@v0.2.0 --path packages/hemoui_web
```

## Compatibility

| `hemoui` Tag | Tested Blood Toolchain | Targets |
|---|---|---|
| `v0.2.0` | `0.0.28` | Windows x86_64, Linux x86_64, macOS arm64, WebAssembly (`wasm32-unknown-unknown`) |
| `v0.1.0` | `0.0.28` | Windows x86_64, Linux x86_64, macOS arm64, WebAssembly (`wasm32-unknown-unknown`) |

> **Pre-alpha notice:** Blood is in `0.x` pre-alpha and breaks frequently before `1.0`. Every `hemoui` release pins and verifies against a specific Blood toolchain version.

## Workspace Architecture & Capabilities

| Package | Role | `caps` | FFI |
|---|---|---|---|
| `packages/hemoui_core` | Retained generational `SlabArena` + SoA layout arrays, persistent `StyleSheet` (`base`/`hover`/`active`/`focus_visible`/`disabled` + typography `font_size`/`font_weight`/`mono`), 2-phase focus-first input router (L/M/R/X1/X2 mouse, 2D scroll, IME priority), focused text caret & muted placeholders, native 2D scrollbars, modal backdrop scrims, `surface`/`spacer` primitives, semantic accessibility tree + `A11yDelta`, and flat `RenderList`/`HostEvent`/`HostCmd` contract | `[]` | None (`blood test --engine vm`) |
| `packages/hemoui_web` | Binary wire protocol v1 codec (`EventBatch` / `FramePacket`), unified single-threaded `WebSession` host runtime, trap-safe `std.hot` opaque handle helpers, and zero-dependency ES module browser runtime (`web/`: WebGPU SDF + Canvas2D typography renderer with synchronous resize repaint and automatic fallback, DOM a11y + IME mirror, non-blocking `fetch` / `setTimeout` bridge) | `[]` | None (`blood test --engine vm`) |
| `examples/web_demo` | Interactive HemoUI Workbench (`Workbench` + `Tokens` tabs, live Dark/Light theme hot-swap, inspector switches, reactive progress meter, clickable 2D ScrollView, modal dialog) compiled to `wasm32-unknown-unknown --emit cdylib` (`216 KB`) | `[]` | `wasm32` `@export` + `hemoui_measure_text` |

## Design Highlights

- **Pure Core & Pure Web Codec (`caps: []`, zero FFI):** All UI tree retention, layout, styling, focus/input routing, accessibility semantics, render-list emission, and binary wire framing run deterministically under `blood test --engine vm` and `pkg/verify`, with zero steady-state heap allocations verified by `@budget(max_heap_allocs: 0)`.
- **Blood-Idiomatic Inline Builder:** Widgets build inside scoped frames and return `@derive(Copy)` `Response` values (`clicked`, `right_clicked`, `middle_clicked`, `hovered`, `changed`, `submitted`), avoiding Blood's `second_class_closure` and callback `needs` limitations while keeping a fully retained arena underneath.
- **One Host Wire Contract & Trap-Safe WebAssembly:** Desktop, Web/WASM, TUI, and Mobile hosts consume the same flat `RenderList` / `HostCmd` / `A11yDelta` contract and feed back `HostEvent`s (including non-blocking `HostCmd.HttpRequest` -> `HostEvent.HttpResponse` over browser `fetch`, avoiding `PoolTasks` single-thread deadlocks). On any Wasm trap, `HemoUiHost` discards the poisoned instance and cleanly re-instantiates a fresh module with full DOM a11y resync.

## Building & Verifying Locally

```sh
blood check
blood test
blood test --engine vm
blood lint
blood build web_demo --release --target wasm32-unknown-unknown --emit cdylib -o examples/web_demo/dist/web_demo.wasm
node --test packages/hemoui_web/web/tests/host-e2e.test.mjs
```

Run the interactive browser demo locally:

```sh
node examples/web_demo/serve.mjs
# Open http://127.0.0.1:4173/examples/web_demo/index.html
```

## Roadmap

Tracked publicly on the [bloodworksdev Roadmap](https://github.com/orgs/bloodworksdev/projects/1):

- `[UI-01]` (`v0.1.0`, shipped): Pure-Blood retained UI core (`packages/hemoui_core`, `caps: []`, zero FFI)
- `[UI-02]` (`v0.1.0`, shipped): WebAssembly (`wasm32`) host (`packages/hemoui_web`, `examples/web_demo`) with WebGPU/Canvas2D, DOM a11y mirror, and non-blocking `fetch` bridge
- `[UI-03]` (next): Zero-friction Desktop host (`packages/hemoui_desktop` — Tier 0 CPU blit + Tier 1 OS GPU: D3D11/Metal/Vulkan)
- `[UI-04]` (later): Composable widget kit (`packages/hemoui_kit`), pure-Blood TUI backend (`packages/hemoui_tui`), and Mobile `staticlib` ABI readiness

## License

[MIT](LICENSE)
