#import <Cocoa/Cocoa.h>
#import <dispatch/dispatch.h>

#import <Carbon/Carbon.h>
#import "keyboard-layout-manager.h"
#include <vector>
#include <string>
#include <cctype>
#include <mutex>
#include <pthread.h>

// Shared between the JS thread and the main thread, which differ when the addon is loaded in a worker.
struct LayoutChangeNotifier {
  std::mutex mutex;
  Napi::ThreadSafeFunction callback;
  bool isStopped = false;

  void Notify() {
    std::lock_guard<std::mutex> lock(mutex);
    if (!isStopped) {
      callback.NonBlockingCall();
    }
  }

  void Stop() {
    std::lock_guard<std::mutex> lock(mutex);
    isStopped = true;
    callback.Release();
  }
};

namespace {

const uint64_t kMainRunLoopPumpIntervalMs = 250;

void OnSelectedInputSourceChanged(CFNotificationCenterRef center, void* observer, CFNotificationName name, const void* object, CFDictionaryRef userInfo) {
  static_cast<LayoutChangeNotifier*>(observer)->Notify();
}

bool IsMainRunLoopRunning() {
  CFRunLoopMode currentMode = CFRunLoopCopyCurrentMode(CFRunLoopGetMain());
  if (!currentMode) {
    return false;
  }
  CFRelease(currentMode);
  return true;
}

void CloseMainRunLoopPump(uv_timer_t** pump) {
  if (!*pump) {
    return;
  }
  uv_close(reinterpret_cast<uv_handle_t*>(*pump), [](uv_handle_t* handle) {
    delete reinterpret_cast<uv_timer_t*>(handle);
  });
  *pump = nullptr;
}

// The notification and the TIS state arrive only through the main thread's run loop, which plain Node never runs.
void PumpMainRunLoopUnlessHostRunsIt(uv_timer_t* pump) {
  if (IsMainRunLoopRunning()) {
    CloseMainRunLoopPump(static_cast<uv_timer_t**>(pump->data));
    return;
  }
  while (CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0, true) == kCFRunLoopRunHandledSource) {}
}

}  // namespace

KeyboardLayoutManager::KeyboardLayoutManager(const Napi::CallbackInfo& info)
  : Napi::ObjectWrap<KeyboardLayoutManager>(info), env(info.Env()) {
  if (!info[0].IsFunction()) {
    Napi::TypeError::New(env, "A layout change callback is required.").ThrowAsJavaScriptException();
    return;
  }

  layoutChangeNotifier = new LayoutChangeNotifier;
  layoutChangeNotifier->callback = Napi::ThreadSafeFunction::New(
      env, info[0].As<Napi::Function>(), "keyboard-layout:did-change", 1, 1);
  layoutChangeNotifier->callback.Unref(env);

  CFNotificationCenterAddObserver(
      CFNotificationCenterGetDistributedCenter(),
      layoutChangeNotifier,
      OnSelectedInputSourceChanged,
      kTISNotifySelectedKeyboardInputSourceChanged,
      NULL,
      CFNotificationSuspensionBehaviorDeliverImmediately);
  isObservingLayoutChanges = true;

  if (pthread_main_np()) {
    StartPumpingMainRunLoop();
  }

  napi_add_env_cleanup_hook(env, OnEnvironmentCleanup, this);
}

KeyboardLayoutManager::~KeyboardLayoutManager() {
  if (isObservingLayoutChanges) {
    napi_remove_env_cleanup_hook(env, OnEnvironmentCleanup, this);
    StopObservingLayoutChanges();
  }
}

void KeyboardLayoutManager::OnEnvironmentCleanup(void* manager) {
  static_cast<KeyboardLayoutManager*>(manager)->StopObservingLayoutChanges();
}

void KeyboardLayoutManager::StartPumpingMainRunLoop() {
  uv_loop_t* loop = nullptr;
  if (napi_get_uv_event_loop(env, &loop) != napi_ok) {
    return;
  }

  mainRunLoopPump = new uv_timer_t;
  mainRunLoopPump->data = &mainRunLoopPump;
  uv_timer_init(loop, mainRunLoopPump);
  uv_timer_start(mainRunLoopPump, PumpMainRunLoopUnlessHostRunsIt, kMainRunLoopPumpIntervalMs, kMainRunLoopPumpIntervalMs);
  uv_unref(reinterpret_cast<uv_handle_t*>(mainRunLoopPump));
}

void KeyboardLayoutManager::StopObservingLayoutChanges() {
  if (!isObservingLayoutChanges) {
    return;
  }
  isObservingLayoutChanges = false;

  CFNotificationCenterRemoveObserver(
      CFNotificationCenterGetDistributedCenter(),
      layoutChangeNotifier,
      kTISNotifySelectedKeyboardInputSourceChanged,
      NULL);
  CloseMainRunLoopPump(&mainRunLoopPump);
  layoutChangeNotifier->Stop();

  // A notification already being delivered on the main thread still holds the notifier.
  LayoutChangeNotifier* stoppedNotifier = layoutChangeNotifier;
  layoutChangeNotifier = nullptr;
  dispatch_async(dispatch_get_main_queue(), ^{
    delete stoppedNotifier;
  });
}

Napi::Value KeyboardLayoutManager::GetInstalledKeyboardLanguages(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();

  @autoreleasepool {
    std::vector<std::string> ret;

    // NB: We have to do this whole rigamarole twice, once for IMEs (i.e.
    // Japanese), and once for keyboard layouts (i.e. English).
    NSDictionary* filter = @{ (__bridge NSString *) kTISPropertyInputSourceType : (__bridge NSString *) kTISTypeKeyboardLayout };
    NSArray* keyboardLayouts = (NSArray *) TISCreateInputSourceList((__bridge CFDictionaryRef) filter, NO);

    for (size_t i=0; i < keyboardLayouts.count; i++) {
      TISInputSourceRef current = (TISInputSourceRef)[keyboardLayouts objectAtIndex:i];

      NSArray* langs = (NSArray*) TISGetInputSourceProperty(current, kTISPropertyInputSourceLanguages);
      std::string str = std::string([(NSString*)[langs objectAtIndex:0] UTF8String]);
      ret.push_back(str);
    }

    filter = @{ (__bridge NSString *) kTISPropertyInputSourceType : (__bridge NSString *) kTISTypeKeyboardInputMode };
    keyboardLayouts = (NSArray *) TISCreateInputSourceList((__bridge CFDictionaryRef) filter, NO);

    for (size_t i=0; i < keyboardLayouts.count; i++) {
      TISInputSourceRef current = (TISInputSourceRef)[keyboardLayouts objectAtIndex:i];

      NSArray* langs = (NSArray*) TISGetInputSourceProperty(current, kTISPropertyInputSourceLanguages);
      std::string str = std::string([(NSString*)[langs objectAtIndex:0] UTF8String]);
      ret.push_back(str);
    }

    Napi::Array result = Napi::Array::New(env, ret.size());
    for (size_t i = 0; i < ret.size(); ++i) {
      const std::string& lang = ret[i];
      result.Set(static_cast<uint32_t>(i), Napi::String::New(env, lang));
    }

    return result;
  }
}

Napi::Value KeyboardLayoutManager::GetCurrentKeyboardLanguage(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  TISInputSourceRef source = TISCopyCurrentKeyboardInputSource();

  NSArray* langs = (NSArray*) TISGetInputSourceProperty(source, kTISPropertyInputSourceLanguages);
  NSString* lang = (NSString*) [langs objectAtIndex:0];

  return Napi::String::New(env, [lang UTF8String]);
}

Napi::Value KeyboardLayoutManager::GetCurrentKeyboardLayout(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  TISInputSourceRef source = TISCopyCurrentKeyboardInputSource();
  CFStringRef sourceId = (CFStringRef) TISGetInputSourceProperty(source, kTISPropertyInputSourceID);
  return Napi::String::New(env, [(NSString *)sourceId UTF8String]);
}

struct KeycodeMapEntry {
  UInt16 virtualKeyCode;
  const char *dom3Code;
};

#define USB_KEYMAP_DECLARATION static const KeycodeMapEntry keyCodeMap[] =
#define USB_KEYMAP(usb, evdev, xkb, win, mac, code, id) {mac, code}

#include "keycode_converter_data.inc"

Napi::Value CharacterForNativeCode(Napi::Env env, const UCKeyboardLayout* keyboardLayout, UInt16 virtualKeyCode, EventModifiers modifiers) {
  // See https://developer.apple.com/reference/coreservices/1390584-uckeytranslate?language=objc
  UInt32 modifierKeyState = (modifiers >> 8) & 0xFF;
  UInt32 deadKeyState = 0;
  UniChar characters[4] = {0, 0, 0, 0};
  UniCharCount charCount = 0;
  OSStatus status = UCKeyTranslate(
      keyboardLayout,
      static_cast<UInt16>(virtualKeyCode),
      kUCKeyActionDown,
      modifierKeyState,
      LMGetKbdLast(),
      kUCKeyTranslateNoDeadKeysBit,
      &deadKeyState,
      sizeof(characters) / sizeof(characters[0]),
      &charCount,
      characters);

  // If the previous key was dead, translate again with the same dead key
  // state to get a printable character.
  if (status == noErr && deadKeyState != 0) {
    status = UCKeyTranslate(
        keyboardLayout,
        static_cast<UInt16>(virtualKeyCode),
        kUCKeyActionDown,
        modifierKeyState,
        LMGetKbdLast(),
        kUCKeyTranslateNoDeadKeysBit,
        &deadKeyState,
        sizeof(characters) / sizeof(characters[0]),
        &charCount,
        characters);
  }

  if (status == noErr && !std::iscntrl(characters[0])) {
    return Napi::String::New(env, reinterpret_cast<const char16_t *>(characters), static_cast<size_t>(charCount));
  } else {
    return env.Null();
  }
}

Napi::Value KeyboardLayoutManager::GetCurrentKeymap(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  TISInputSourceRef source = TISCopyCurrentKeyboardLayoutInputSource();
  CFDataRef layoutData = static_cast<CFDataRef>(TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData));

  if (layoutData == NULL) {
    return env.Null();
  }

  const UCKeyboardLayout* keyboardLayout = reinterpret_cast<const UCKeyboardLayout*>(CFDataGetBytePtr(layoutData));

  Napi::Object result = Napi::Object::New(env);

  size_t keyCodeMapSize = sizeof(keyCodeMap) / sizeof(keyCodeMap[0]);
  for (size_t i = 0; i < keyCodeMapSize; i++) {
    const char *dom3Code = keyCodeMap[i].dom3Code;
    int virtualKeyCode = keyCodeMap[i].virtualKeyCode;
    if (dom3Code && virtualKeyCode < 0xffff) {
      Napi::Value unmodified = CharacterForNativeCode(env, keyboardLayout, virtualKeyCode, 0);
      Napi::Value withShift = CharacterForNativeCode(env, keyboardLayout, virtualKeyCode, (1 << shiftKeyBit));
      Napi::Value withAltGraph = CharacterForNativeCode(env, keyboardLayout, virtualKeyCode, (1 << optionKeyBit));
      Napi::Value withAltGraphShift = CharacterForNativeCode(env, keyboardLayout, virtualKeyCode, (1 << shiftKeyBit) | (1 << optionKeyBit));

      if (unmodified.IsString() || withShift.IsString() || withAltGraph.IsString() || withAltGraphShift.IsString()) {
        Napi::Object entry = Napi::Object::New(env);
        entry.Set("unmodified", unmodified);
        entry.Set("withShift", withShift);
        entry.Set("withAltGraph", withAltGraph);
        entry.Set("withAltGraphShift", withAltGraphShift);

        result.Set(dom3Code, entry);
      }
    }
  }

  return result;
}
