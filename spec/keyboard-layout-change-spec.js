'use strict'

// These specs stub the native binding so the layout-change event can be
// exercised on any platform without switching the real keyboard layout.
describe('Keyboard Layout change event', () => {
  const US_LAYOUT = 'com.apple.keylayout.US'
  const DVORAK_LAYOUT = 'com.apple.keylayout.Dvorak'
  const KEYMAPS_BY_LAYOUT = {
    [US_LAYOUT]: { KeyS: { unmodified: 's', withShift: 'S' } },
    [DVORAK_LAYOUT]: { KeyS: { unmodified: 'o', withShift: 'O' } }
  }

  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

  let constructionCount
  let nativeLayout
  let notifyNativeLayoutChange
  let KeyboardLayout

  function switchNativeLayout (layout) {
    nativeLayout = layout
    notifyNativeLayoutChange()
  }

  beforeEach(() => {
    jest.resetModules()
    constructionCount = 0
    nativeLayout = US_LAYOUT
    notifyNativeLayoutChange = null

    jest.doMock('node-gyp-build', () => () => ({
      KeyboardLayoutManager: function KeyboardLayoutManager (callback) {
        constructionCount += 1
        notifyNativeLayoutChange = callback
        return {
          getCurrentKeyboardLayout: () => nativeLayout,
          getCurrentKeyboardLanguage: () => 'en',
          getInstalledKeyboardLanguages: () => ['en'],
          getCurrentKeymap: () => KEYMAPS_BY_LAYOUT[nativeLayout]
        }
      }
    }))

    KeyboardLayout = require('../lib/keyboard-layout')
  })

  describe('.onDidChangeCurrentKeyboardLayout(callback)', () => {
    it('starts the native observation when a caller only subscribes', () => {
      KeyboardLayout.onDidChangeCurrentKeyboardLayout(() => {})

      expect(constructionCount).toBe(1)
      expect(typeof notifyNativeLayoutChange).toBe('function')
    })

    it('calls back with the new layout when the native layout changes', () => {
      const callback = jest.fn()
      KeyboardLayout.onDidChangeCurrentKeyboardLayout(callback)

      switchNativeLayout(DVORAK_LAYOUT)

      expect(callback.mock.calls).toEqual([[DVORAK_LAYOUT]])
    })

    it('does not call back when the native side reports a change but the layout is the same', () => {
      const callback = jest.fn()
      KeyboardLayout.onDidChangeCurrentKeyboardLayout(callback)

      switchNativeLayout(DVORAK_LAYOUT)
      notifyNativeLayoutChange()
      notifyNativeLayoutChange()

      expect(callback).toHaveBeenCalledTimes(1)
    })

    it('calls back again when the layout switches back', () => {
      const callback = jest.fn()
      KeyboardLayout.onDidChangeCurrentKeyboardLayout(callback)

      switchNativeLayout(DVORAK_LAYOUT)
      switchNativeLayout(US_LAYOUT)

      expect(callback.mock.calls).toEqual([[DVORAK_LAYOUT], [US_LAYOUT]])
    })

    it('stops calling back once the subscription is disposed', () => {
      const callback = jest.fn()
      const subscription = KeyboardLayout.onDidChangeCurrentKeyboardLayout(callback)

      subscription.dispose()
      switchNativeLayout(DVORAK_LAYOUT)

      expect(callback).not.toHaveBeenCalled()
    })

    it('returns the keymap of the new layout from inside the callback', () => {
      expect(KeyboardLayout.getCurrentKeymap()).toEqual(KEYMAPS_BY_LAYOUT[US_LAYOUT])

      const keymapsSeenOnChange = []
      KeyboardLayout.onDidChangeCurrentKeyboardLayout(() => {
        keymapsSeenOnChange.push(KeyboardLayout.getCurrentKeymap())
      })
      switchNativeLayout(DVORAK_LAYOUT)

      expect(keymapsSeenOnChange).toEqual([KEYMAPS_BY_LAYOUT[DVORAK_LAYOUT]])
    })
  })

  describe('on Windows, where the native manager does not report changes', () => {
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' })
      jest.useFakeTimers()
    })

    afterEach(() => {
      jest.useRealTimers()
      Object.defineProperty(process, 'platform', originalPlatform)
    })

    it('calls back with the new layout within a second of the switch', () => {
      const callback = jest.fn()
      KeyboardLayout.onDidChangeCurrentKeyboardLayout(callback)

      nativeLayout = '00000407'
      jest.advanceTimersByTime(1000)

      expect(callback.mock.calls).toEqual([['00000407']])
    })

    it('does not call back while the layout stays the same', () => {
      const callback = jest.fn()
      KeyboardLayout.onDidChangeCurrentKeyboardLayout(callback)

      jest.advanceTimersByTime(5000)

      expect(callback).not.toHaveBeenCalled()
    })

    it('checks the layout with a single timer however many callers subscribe', () => {
      KeyboardLayout.onDidChangeCurrentKeyboardLayout(() => {})
      KeyboardLayout.onDidChangeCurrentKeyboardLayout(() => {})
      KeyboardLayout.getCurrentKeymap()

      expect(jest.getTimerCount()).toBe(1)
    })

    it('does not keep the process alive', () => {
      jest.useRealTimers()
      const setIntervalSpy = jest.spyOn(global, 'setInterval')

      KeyboardLayout.onDidChangeCurrentKeyboardLayout(() => {})
      const layoutPollTimer = setIntervalSpy.mock.results[0].value
      const keepsProcessAlive = layoutPollTimer.hasRef()
      clearInterval(layoutPollTimer)
      setIntervalSpy.mockRestore()

      expect(keepsProcessAlive).toBe(false)
    })
  })

  describe('on platforms whose native manager reports changes', () => {
    it('does not check the layout on a timer', () => {
      Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'darwin' })
      jest.useFakeTimers()
      KeyboardLayout.onDidChangeCurrentKeyboardLayout(() => {})
      const timerCount = jest.getTimerCount()
      jest.useRealTimers()
      Object.defineProperty(process, 'platform', originalPlatform)

      expect(timerCount).toBe(0)
    })
  })

  describe('.observeCurrentKeyboardLayout(callback)', () => {
    it('calls back with the current layout, then with each new layout', () => {
      const callback = jest.fn()
      KeyboardLayout.observeCurrentKeyboardLayout(callback)

      switchNativeLayout(DVORAK_LAYOUT)

      expect(callback.mock.calls).toEqual([[US_LAYOUT], [DVORAK_LAYOUT]])
    })
  })
})
