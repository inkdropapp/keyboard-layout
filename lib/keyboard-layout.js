'use strict'

const path = require('path')
const Emitter = require('event-kit').Emitter
const { KeyboardLayoutManager } = require('node-gyp-build')(path.join(__dirname, '..'))

const FALLBACK_KEYBOARD_LAYOUT = 'us'
const DID_CHANGE_CURRENT_KEYBOARD_LAYOUT = 'did-change-current-keyboard-layout'
const PLATFORM_WITHOUT_NATIVE_CHANGE_EVENT = 'win32'
const LAYOUT_POLL_INTERVAL_MS = 1000

const emitter = new Emitter()
const keymapsByLayoutName = new Map()

let nativeManager = null
let nativeManagerUnavailable = false
let lastObservedLayout = null

/**
 * Builds the native manager on first use, returning null when the platform
 * cannot supply a keyboard layout.
 *
 * Construction is deferred rather than done at module scope because the Linux
 * backend opens an X display in its constructor. Doing that on `require` takes
 * down any process that has no reachable display — a Wayland session without
 * XWayland, a headless container — even when the caller never asks for a
 * keymap.
 *
 * Constructing the manager also starts the layout-change observation.
 *
 * @returns {object|null} The native manager, or null when unavailable.
 */
function getNativeManager () {
  if (nativeManager || nativeManagerUnavailable) return nativeManager

  try {
    nativeManager = new KeyboardLayoutManager(emitIfLayoutChanged)
    lastObservedLayout = nativeManager.getCurrentKeyboardLayout()
    if (process.platform === PLATFORM_WITHOUT_NATIVE_CHANGE_EVENT) {
      setInterval(emitIfLayoutChanged, LAYOUT_POLL_INTERVAL_MS).unref()
    }
  } catch (error) {
    nativeManagerUnavailable = true
    process.emitWarning(
      `Keyboard layout detection is unavailable (${error.message}). ` +
      'Falling back to an empty keymap.',
      'KeyboardLayoutWarning'
    )
  }

  return nativeManager
}

/**
 * Emits the change event when the layout differs from the last observed one.
 * The operating system can report one switch several times, and can report
 * changes that leave the layout identifier as it was.
 */
function emitIfLayoutChanged () {
  const currentLayout = getCurrentKeyboardLayout()
  if (currentLayout === lastObservedLayout) return

  lastObservedLayout = currentLayout
  emitter.emit(DID_CHANGE_CURRENT_KEYBOARD_LAYOUT, currentLayout)
}

function getCurrentKeymap () {
  const manager = getNativeManager()
  if (!manager) return {}

  const currentLayout = getCurrentKeyboardLayout()
  let currentKeymap = keymapsByLayoutName.get(currentLayout)
  if (!currentKeymap) {
    currentKeymap = manager.getCurrentKeymap()
    keymapsByLayoutName.set(currentLayout, currentKeymap)
  }
  return currentKeymap
}

function getCurrentKeyboardLayout () {
  const manager = getNativeManager()
  return manager ? manager.getCurrentKeyboardLayout() : FALLBACK_KEYBOARD_LAYOUT
}

function getCurrentKeyboardLanguage () {
  const manager = getNativeManager()
  return manager ? manager.getCurrentKeyboardLanguage() : FALLBACK_KEYBOARD_LAYOUT
}

function getInstalledKeyboardLanguages () {
  const manager = getNativeManager()
  if (!manager) return []

  var languages = {}

  for (var language of (manager.getInstalledKeyboardLanguages() || [])) {
    languages[language] = true
  }

  return Object.keys(languages)
}

/**
 * Calls back with the new layout identifier each time the operating system's
 * keyboard layout changes. Subscribing does not keep the process alive.
 *
 * @param {function(string): void} callback - Receives the new layout identifier.
 * @returns {Disposable} Call `dispose()` to unsubscribe.
 */
function onDidChangeCurrentKeyboardLayout (callback) {
  getNativeManager()
  return emitter.on(DID_CHANGE_CURRENT_KEYBOARD_LAYOUT, callback)
}

function observeCurrentKeyboardLayout (callback) {
  callback(getCurrentKeyboardLayout())
  return onDidChangeCurrentKeyboardLayout(callback)
}

module.exports = {
  getCurrentKeymap: getCurrentKeymap,
  getCurrentKeyboardLayout: getCurrentKeyboardLayout,
  getCurrentKeyboardLanguage: getCurrentKeyboardLanguage,
  getInstalledKeyboardLanguages: getInstalledKeyboardLanguages,
  onDidChangeCurrentKeyboardLayout: onDidChangeCurrentKeyboardLayout,
  observeCurrentKeyboardLayout: observeCurrentKeyboardLayout
}
