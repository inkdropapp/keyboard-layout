'use strict'

const path = require('path')
const { execFile } = require('child_process')

const INPUT_SOURCE_CHANGED_NOTIFICATION = 'com.apple.Carbon.TISNotifySelectedKeyboardInputSourceChanged'
const POST_NOTIFICATION_SCRIPT = `
  ObjC.import('Foundation')
  $.NSDistributedNotificationCenter.defaultCenter
    .postNotificationNameObjectUserInfoDeliverImmediately('${INPUT_SOURCE_CHANGED_NOTIFICATION}', $(), $(), true)
`

/**
 * Posts the notification macOS sends when the input source changes, without
 * changing the input source.
 *
 * @returns {Promise<void>} Resolves once the notification is posted.
 */
function postInputSourceChangedNotification () {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', POST_NOTIFICATION_SCRIPT], (error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

const describeOnMac = process.platform === 'darwin' ? describe : describe.skip

describeOnMac('Native keyboard layout manager on macOS', () => {
  const { KeyboardLayoutManager } = require('node-gyp-build')(path.join(__dirname, '..'))

  it('requires a callback', () => {
    expect(() => new KeyboardLayoutManager()).toThrow('A layout change callback is required.')
  })

  it('calls back on the JS thread when macOS reports an input source change', async () => {
    const layoutChanged = new Promise((resolve) => {
      const manager = new KeyboardLayoutManager(() => resolve(manager))
    })

    await postInputSourceChangedNotification()

    const manager = await layoutChanged
    expect(typeof manager.getCurrentKeyboardLayout()).toBe('string')
  })
})
