'use strict'

// These specs stub the native binding so the lazy-construction and
// no-display fallback behaviour can be exercised on any platform.
describe('Keyboard Layout without a usable native manager', () => {
  const NATIVE_KEYMAP = { KeyS: { unmodified: 's', withShift: 'S' } }

  let constructionCount
  let emitWarningSpy

  beforeEach(() => {
    jest.resetModules()
    constructionCount = 0
    emitWarningSpy = jest.spyOn(process, 'emitWarning').mockImplementation(() => {})
  })

  afterEach(() => {
    emitWarningSpy.mockRestore()
  })

  function mockNativeBinding ({ throwOnConstruct }) {
    jest.doMock('node-gyp-build', () => () => ({
      KeyboardLayoutManager: function KeyboardLayoutManager () {
        constructionCount += 1
        if (throwOnConstruct) {
          throw new Error('Could not connect to X display.')
        }
        return {
          getCurrentKeyboardLayout: () => 'com.apple.keylayout.US',
          getCurrentKeyboardLanguage: () => 'en',
          getInstalledKeyboardLanguages: () => ['en', 'en'],
          getCurrentKeymap: () => NATIVE_KEYMAP
        }
      }
    }))
  }

  describe('when the native manager can be constructed', () => {
    beforeEach(() => mockNativeBinding({ throwOnConstruct: false }))

    it('does not construct the native manager at import time', () => {
      require('../lib/keyboard-layout')
      expect(constructionCount).toBe(0)
    })

    it('constructs the native manager once, on first use', () => {
      const KeyboardLayout = require('../lib/keyboard-layout')

      KeyboardLayout.getCurrentKeyboardLayout()
      KeyboardLayout.getCurrentKeymap()
      KeyboardLayout.getInstalledKeyboardLanguages()

      expect(constructionCount).toBe(1)
    })

    it('delegates to the native manager', () => {
      const KeyboardLayout = require('../lib/keyboard-layout')

      expect(KeyboardLayout.getCurrentKeyboardLayout()).toBe('com.apple.keylayout.US')
      expect(KeyboardLayout.getCurrentKeyboardLanguage()).toBe('en')
      expect(KeyboardLayout.getInstalledKeyboardLanguages()).toEqual(['en'])
      expect(KeyboardLayout.getCurrentKeymap()).toEqual(NATIVE_KEYMAP)
    })
  })

  describe('when the native manager throws (no X display)', () => {
    beforeEach(() => mockNativeBinding({ throwOnConstruct: true }))

    it('imports without throwing', () => {
      expect(() => require('../lib/keyboard-layout')).not.toThrow()
    })

    it('returns an empty keymap instead of throwing', () => {
      const KeyboardLayout = require('../lib/keyboard-layout')
      expect(KeyboardLayout.getCurrentKeymap()).toEqual({})
    })

    it('reports the fallback keyboard layout and language', () => {
      const KeyboardLayout = require('../lib/keyboard-layout')

      expect(KeyboardLayout.getCurrentKeyboardLayout()).toBe('us')
      expect(KeyboardLayout.getCurrentKeyboardLanguage()).toBe('us')
    })

    it('reports no installed keyboard languages', () => {
      const KeyboardLayout = require('../lib/keyboard-layout')
      expect(KeyboardLayout.getInstalledKeyboardLanguages()).toEqual([])
    })

    it('calls observers back with the fallback layout', () => {
      const KeyboardLayout = require('../lib/keyboard-layout')
      const callback = jest.fn()

      const disposable = KeyboardLayout.observeCurrentKeyboardLayout(callback)
      disposable.dispose()

      expect(callback.mock.calls).toEqual([['us']])
    })

    it('does not retry construction on every call', () => {
      const KeyboardLayout = require('../lib/keyboard-layout')

      KeyboardLayout.getCurrentKeymap()
      KeyboardLayout.getCurrentKeyboardLayout()
      KeyboardLayout.getInstalledKeyboardLanguages()

      expect(constructionCount).toBe(1)
    })

    it('warns once so the degradation is diagnosable', () => {
      const KeyboardLayout = require('../lib/keyboard-layout')

      KeyboardLayout.getCurrentKeymap()
      KeyboardLayout.getCurrentKeyboardLayout()

      expect(emitWarningSpy).toHaveBeenCalledTimes(1)
    })
  })
})
