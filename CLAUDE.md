# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a native Node.js module that provides keyboard layout detection, key mapping, and layout-change events on macOS, Windows, and Linux/FreeBSD. It originated from the Atom project and is now maintained by Inkdrop. Its main consumer is the Inkdrop desktop app, which loads it in Electron's main process.

## Commands

The repository uses pnpm and the Node.js version in `.nvmrc`. Run tooling through `mise exec --` so that version is used.

```bash
pnpm install            # Installs dependencies and builds the native module
pnpm test               # Runs the Jest specs
pnpm test -- --coverage # Runs the specs with a coverage report
pnpm run rebuild        # Rebuilds the native module after C++ changes
pnpm run prebuild       # Builds a Node-API prebuild into prebuilds/
```

On Linux the specs need an X display: `xvfb-run --auto-servernum pnpm test`.

## Architecture

### High-Level Structure
- **JavaScript API** (`lib/keyboard-layout.js`): Main entry point providing the public API. It builds the native manager lazily, caches keymaps by layout name, and emits the change event.
- **Native Bindings** (`src/`): Platform-specific C++ implementations
  - `keyboard-layout-manager.h`: Class declaration shared by all platforms
  - `keyboard-layout-manager.cc`: Node-API module registration
  - `keyboard-layout-manager-mac.mm`: macOS implementation using Carbon (TIS) and CoreFoundation
  - `keyboard-layout-manager-windows.cc`: Windows implementation using the Win32 API
  - `keyboard-layout-manager-linux.cc`: Linux/FreeBSD implementation using X11/XKB/xkbfile

### Key Design Patterns
1. **Platform Abstraction**: Conditional compilation in `binding.gyp` includes the platform-specific implementation
2. **Event System**: `event-kit` emits layout change notifications to subscribers
3. **Native Bridge**: Node-API through `node-addon-api` (`NAPI_VERSION=8`, C++ exceptions disabled), so one binary per platform and architecture works on every Node.js and Electron release
4. **Prebuilds**: Built with `prebuildify`, shipped inside the npm package, and loaded with `node-gyp-build`
5. **Lazy Construction**: The native manager is built on first use, not on `require`, and the module degrades to fallback values when no layout source is available

### API Surface
The module exports 6 functions:
- `getCurrentKeyboardLayout()`: Returns the current layout ID
- `getCurrentKeyboardLanguage()`: Returns the current language
- `getInstalledKeyboardLanguages()`: Lists the available languages
- `getCurrentKeymap()`: Maps each DOM `KeyboardEvent.code` to its characters
- `onDidChangeCurrentKeyboardLayout(callback)`: Calls back with the new layout ID on each change
- `observeCurrentKeyboardLayout(callback)`: Calls back with the current layout ID, then on each change

### Layout Change Event
- The native manager takes a callback in its constructor and calls it when the layout may have changed. `lib/keyboard-layout.js` compares the layout ID with the last one and emits only on a real change.
- Subscribing constructs the native manager, which starts the observation. No handle or timer keeps the process alive.
- The callback always runs on the JS thread, through a `Napi::ThreadSafeFunction`.

## Platform-Specific Notes

### macOS
- Returns layout IDs like `"com.apple.keylayout.US"`; an input method has its own ID
- Observes `kTISNotifySelectedKeyboardInputSourceChanged` on the distributed notification center
- macOS delivers that notification, and refreshes what the TIS functions return, only through the main thread's run loop. Electron runs that loop. In plain Node the module runs it from a 250 ms timer, which closes itself once it sees the host running the loop.

### Windows
- Returns layout IDs as hex strings (e.g., `"00000409"` for US English)
- Reads the layout of the calling thread and never changes it
- Has no native change notification: `lib/keyboard-layout.js` compares the layout ID on a 1 s timer

### Linux/FreeBSD
- Requires X11 and xkbfile libraries at runtime, and a reachable X display
- Returns the XKB layout names with the active group index (e.g., `"us,fr [1]"`)
- Observes XKB events on its X connection through a libuv poll handle, plus a check handle for events Xlib has already queued
- Stops observing when the X connection is lost, because reading from a lost connection makes Xlib exit the process

## Testing Strategy
- Specs are in `spec/` and run with Jest (`jest.config.js`)
- `keyboard-layout-spec.js`: the public API against the real native module, with platform-specific cases
- `keyboard-layout-fallback-spec.js`: lazy construction and the no-display fallback, with a mocked native binding
- `keyboard-layout-change-spec.js`: the change event and the Windows timer, with a mocked native binding
- `keyboard-layout-native-event-spec.js`: macOS only; posts the real system notification without changing the layout
- A real layout switch is not covered by the specs. Check it by hand on macOS, and under Xvfb with `setxkbmap` on Linux.

## CI and Releasing
- `.github/workflows/ci.yml` builds and tests on every push, on the newest runner images
- `.github/workflows/release.yml` builds the prebuilds on a `v*` tag and attaches them to a GitHub Release. Linux prebuilds are built on Ubuntu 24.04 so they load on distributions with an older glibc.
- Publishing to npm is done locally by the maintainer; see the README
