# inkdrop-keyboard-layout

[![CI](https://github.com/inkdropapp/keyboard-layout/actions/workflows/ci.yml/badge.svg)](https://github.com/inkdropapp/keyboard-layout/actions/workflows/ci.yml)

Read and observe the current keyboard layout on macOS, Windows, and Linux/FreeBSD.

Maintained by [Inkdrop](https://www.inkdrop.app/); originally from the Atom project. This is a [Node-API (N-API)](https://nodejs.org/api/n-api.html) native addon, so a single prebuilt binary per platform/arch works on every modern Node.js and Electron release (including Electron 42+) — no per-version rebuild or `electron-rebuild` required.

## Installation

```sh
npm install inkdrop-keyboard-layout
```

Prebuilt binaries for macOS, Windows, and Linux (x64 and arm64) are bundled in the package and selected automatically by [node-gyp-build](https://github.com/prebuild/node-gyp-build). If no prebuild matches your platform, it is compiled from source on install, which requires a C++ toolchain (and, on Linux/FreeBSD, the X11 development headers `libx11-dev` and `libxkbfile-dev`).

## Usage

To get the current keyboard layout, call `getCurrentKeyboardLayout`. It returns the string identifier of the current layout based on the value returned by the operating system.

```js
const KeyboardLayout = require("inkdrop-keyboard-layout");
KeyboardLayout.getCurrentKeyboardLayout(); // => "com.apple.keylayout.Dvorak"
```

To return characters for various modifier states based on a DOM 3 `KeyboardEvent.code` value and the current system keyboard layout, use `getCurrentKeymap()`:

```js
const KeyboardLayout = require("inkdrop-keyboard-layout");
KeyboardLayout.getCurrentKeymap()["KeyS"];
/*
On a US layout, this returns:
{
  unmodified: 's',
  withShift: 'S',
  withAltGraph: 'ß',
  withAltGraphShift: 'Í'
}
*/
```

The remaining methods are `getCurrentKeyboardLanguage()` (returns the current language) and `getInstalledKeyboardLanguages()` (returns an array of available languages).

`onDidChangeCurrentKeyboardLayout` and `observeCurrentKeyboardLayout` register a callback; `observeCurrentKeyboardLayout` also invokes it immediately with the current layout:

```js
const KeyboardLayout = require("inkdrop-keyboard-layout");
const subscription = KeyboardLayout.observeCurrentKeyboardLayout((layout) =>
  console.log(layout),
);
subscription.dispose(); // to unsubscribe later
```

### Layout change events

`onDidChangeCurrentKeyboardLayout(callback)` calls back with the new layout identifier each time the user switches the operating system's keyboard layout. Inside the callback, `getCurrentKeyboardLayout()` and `getCurrentKeymap()` already return the new layout's values.

```js
const KeyboardLayout = require("inkdrop-keyboard-layout");
KeyboardLayout.onDidChangeCurrentKeyboardLayout((layout) => {
  console.log(layout, KeyboardLayout.getCurrentKeymap());
});
```

- The callback runs on the JS thread, once per change: repeated reports of the same layout are dropped.
- Observation starts with the first subscription (or the first call to any other method) and does not keep the process alive.
- When no keyboard layout is available (see below), the callback is never called.

How a change is detected depends on the platform:

| Platform | Detection | Delay |
| --- | --- | --- |
| macOS | The `kTISNotifySelectedKeyboardInputSourceChanged` notification. macOS delivers it through the main thread's run loop. Electron runs that loop; in a plain Node process the module runs it itself every 250 ms. | None under Electron, up to 250 ms in plain Node |
| Linux/FreeBSD | XKB events on the module's X connection: a new keyboard description (`setxkbmap`) or a switch of the active layout group. | None |
| Windows | A timer compares the layout identifier once a second. | Up to 1 s |

On macOS, switching to an input method (for example Japanese) changes the layout identifier, so it fires the event too.

On Windows, every method reads the layout of the thread that calls it, and never changes it. Call the module from the thread that owns your windows (Electron's main process) to get the layout the user types with in your app. This matters when "Let me use a different input method for each app window" is turned on, because each app then has its own layout.

## When no keyboard layout is available

The native layout source is opened lazily, on the first call — importing this module never touches the windowing system. On Linux/FreeBSD the backend needs an X display, so on a Wayland session without XWayland (or in a headless container) there is nothing to read. That is a supported state rather than an error: the methods degrade instead of throwing, and a one-time `process` warning is emitted so the degradation is visible.

| Method | Value when no layout source is available |
| --- | --- |
| `getCurrentKeymap()` | `{}` |
| `getCurrentKeyboardLayout()` | `'us'` |
| `getCurrentKeyboardLanguage()` | `'us'` |
| `getInstalledKeyboardLanguages()` | `[]` |

Callers should treat an empty keymap as "use your own fallback table" — the same contract VS Code's `native-keymap` has. An importer that crashed on a missing X display would otherwise take down the whole renderer over a keyboard-layout detail.

## Development

This repository uses [pnpm](https://pnpm.io/) and the Node.js version in `.nvmrc`.

```sh
pnpm install       # install deps and build the addon
pnpm test          # run the jest specs
pnpm run rebuild   # rebuild the native addon after editing C++ in src/
```

On Linux the specs need an X display; without one, run them with `xvfb-run --auto-servernum pnpm test`.

## Releasing

Prebuilt binaries are built in CI and shipped **inside the npm package** — the loader (`node-gyp-build`) reads them from the installed package, not from GitHub Releases. Publishing is done locally so no long-lived npm token is stored in CI.

1. Bump the version and push the tag:

   ```sh
   npm version <patch|minor|major>
   git push --follow-tags
   ```

2. The [`Release` workflow](.github/workflows/release.yml) triggers on the `v*` tag, builds a Node-API prebuild for each target, and attaches them to a GitHub Release:

   | OS      | Architectures |
   | ------- | ------------- |
   | macOS   | x64, arm64    |
   | Linux   | x64, arm64    |
   | Windows | x64, arm64    |

   The Linux prebuilds are built on Ubuntu 24.04, not on the newest image, so that they load on distributions with an older glibc. The [`CI` workflow](.github/workflows/ci.yml) runs the specs on the newest images.

3. Download those binaries into `prebuilds/` (requires the [GitHub CLI](https://cli.github.com/), authenticated via `gh auth login`):

   ```sh
   pnpm fetch-prebuilds
   ```

4. Publish to npm (prompts for your 2FA one-time password):

   ```sh
   npm publish
   ```

Prebuilds are produced with [prebuildify](https://github.com/prebuild/prebuildify) and loaded with [node-gyp-build](https://github.com/prebuild/node-gyp-build).

The `prebuild` script passes `--name node.napi --tag-armv` so the binaries are named `node.napi.node` / `node.napi.armv8.node` rather than prebuildify's default `<package>.node`. Both names load fine via `node-gyp-build`, but this convention is also the one [`@electron/rebuild`](https://github.com/electron/rebuild) recognizes — so when a consumer (e.g. an Electron app rebuilding other native modules) runs it, this addon is **skipped** instead of needlessly recompiled from source.
