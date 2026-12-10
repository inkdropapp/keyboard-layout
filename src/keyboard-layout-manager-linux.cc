#include "keyboard-layout-manager.h"

#include <X11/XKBlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XKBrules.h>
#include <cwctype>
#include <cctype>
#include <string>

// Xlib requests that wait for a reply also move events into Xlib's queue, which the poll handle never reports.
struct KeyboardLayoutManager::XEventWatcher {
  uv_poll_t connectionPoll;
  uv_check_t queueCheck;
  int openHandleCount;
  KeyboardLayoutManager* manager;
};

KeyboardLayoutManager::KeyboardLayoutManager(const Napi::CallbackInfo& info)
  : Napi::ObjectWrap<KeyboardLayoutManager>(info), env(info.Env()), xInputContext{nullptr}, xInputMethod{nullptr} {
  if (!info[0].IsFunction()) {
    xDisplay = nullptr;
    Napi::TypeError::New(env, "A layout change callback is required.").ThrowAsJavaScriptException();
    return;
  }

  xDisplay = XOpenDisplay("");
  if (!xDisplay) {
    Napi::Error::New(env, "Could not connect to X display.").ThrowAsJavaScriptException();
    return;
  }

  StartObservingLayoutChanges(info[0].As<Napi::Function>());

  xInputMethod = XOpenIM(xDisplay, 0, 0, 0);
  if (!xInputMethod) {
    return;
  }

  XIMStyles* styles = 0;
  if (XGetIMValues(xInputMethod, XNQueryInputStyle, &styles, NULL) || !styles) {
    return;
  }

  XIMStyle bestMatchStyle = 0;
  for (int i = 0; i < styles->count_styles; i++) {
    XIMStyle thisStyle = styles->supported_styles[i];
    if (thisStyle == (XIMPreeditNothing | XIMStatusNothing))
    {
      bestMatchStyle = thisStyle;
      break;
    }
  }
  XFree(styles);
  if (!bestMatchStyle) {
    return;
  }

  Window window;
  int revert_to;
  XGetInputFocus(xDisplay, &window, &revert_to);
  if (window != BadRequest) {
    xInputContext = XCreateIC(
      xInputMethod, XNInputStyle, bestMatchStyle, XNClientWindow, window,
      XNFocusWindow, window, NULL
    );
  }
}

void KeyboardLayoutManager::StartObservingLayoutChanges(Napi::Function callback) {
  int xkbOpcode, xkbError;
  int xkbMajorVersion = XkbMajorVersion;
  int xkbMinorVersion = XkbMinorVersion;
  if (!XkbQueryExtension(xDisplay, &xkbOpcode, &xkbEventType, &xkbError, &xkbMajorVersion, &xkbMinorVersion)) {
    return;
  }

  uv_loop_t* loop = nullptr;
  if (napi_get_uv_event_loop(env, &loop) != napi_ok) {
    return;
  }

  const unsigned long keyboardReplacedEvents = XkbNewKeyboardNotifyMask | XkbMapNotifyMask;
  XkbSelectEvents(xDisplay, XkbUseCoreKbd, keyboardReplacedEvents, keyboardReplacedEvents);
  XkbSelectEventDetails(xDisplay, XkbUseCoreKbd, XkbStateNotify, XkbGroupStateMask, XkbGroupStateMask);
  XFlush(xDisplay);

  layoutChangedCallback = Napi::ThreadSafeFunction::New(env, callback, "keyboard-layout:did-change", 1, 1);
  layoutChangedCallback.Unref(env);

  xEventWatcher = new XEventWatcher;
  xEventWatcher->manager = this;
  xEventWatcher->openHandleCount = 2;

  uv_poll_init(loop, &xEventWatcher->connectionPoll, ConnectionNumber(xDisplay));
  xEventWatcher->connectionPoll.data = xEventWatcher;
  uv_poll_start(&xEventWatcher->connectionPoll, UV_READABLE | UV_DISCONNECT, OnXConnectionReadable);
  uv_unref(reinterpret_cast<uv_handle_t*>(&xEventWatcher->connectionPoll));

  uv_check_init(loop, &xEventWatcher->queueCheck);
  xEventWatcher->queueCheck.data = xEventWatcher;
  uv_check_start(&xEventWatcher->queueCheck, OnEventLoopChecked);
  uv_unref(reinterpret_cast<uv_handle_t*>(&xEventWatcher->queueCheck));

  isObservingLayoutChanges = true;
  napi_add_env_cleanup_hook(env, OnEnvironmentCleanup, this);
}

void KeyboardLayoutManager::OnXConnectionReadable(uv_poll_t* connectionPoll, int status, int events) {
  KeyboardLayoutManager* manager = static_cast<XEventWatcher*>(connectionPoll->data)->manager;
  // Reading from a lost connection makes Xlib exit the process.
  if (status < 0 || (events & UV_DISCONNECT)) {
    napi_remove_env_cleanup_hook(manager->env, OnEnvironmentCleanup, manager);
    manager->StopObservingLayoutChanges();
    return;
  }
  manager->DispatchXEvents(QueuedAfterReading);
}

void KeyboardLayoutManager::OnEventLoopChecked(uv_check_t* queueCheck) {
  static_cast<XEventWatcher*>(queueCheck->data)->manager->DispatchXEvents(QueuedAlready);
}

void KeyboardLayoutManager::DispatchXEvents(int queueMode) {
  bool hasKeyboardChanged = false;
  while (XEventsQueued(xDisplay, queueMode) > 0) {
    XEvent event;
    XNextEvent(xDisplay, &event);
    if (XFilterEvent(&event, None)) {
      continue;
    }
    if (event.type == xkbEventType) {
      hasKeyboardChanged = true;
    }
  }

  if (hasKeyboardChanged) {
    layoutChangedCallback.NonBlockingCall();
  }
}

void KeyboardLayoutManager::OnWatcherHandleClosed(uv_handle_t* handle) {
  XEventWatcher* watcher = static_cast<XEventWatcher*>(handle->data);
  watcher->openHandleCount -= 1;
  if (watcher->openHandleCount == 0) {
    delete watcher;
  }
}

void KeyboardLayoutManager::OnEnvironmentCleanup(void* manager) {
  static_cast<KeyboardLayoutManager*>(manager)->StopObservingLayoutChanges();
}

void KeyboardLayoutManager::StopObservingLayoutChanges() {
  if (!isObservingLayoutChanges) {
    return;
  }
  isObservingLayoutChanges = false;

  uv_close(reinterpret_cast<uv_handle_t*>(&xEventWatcher->connectionPoll), OnWatcherHandleClosed);
  uv_close(reinterpret_cast<uv_handle_t*>(&xEventWatcher->queueCheck), OnWatcherHandleClosed);
  xEventWatcher = nullptr;
  layoutChangedCallback.Release();
}

KeyboardLayoutManager::~KeyboardLayoutManager() {
  if (isObservingLayoutChanges) {
    napi_remove_env_cleanup_hook(env, OnEnvironmentCleanup, this);
    StopObservingLayoutChanges();
  }

  if (xInputContext) {
    XDestroyIC(xInputContext);
  }

  if (xInputMethod) {
    XCloseIM(xInputMethod);
  }

  if (xDisplay) {
    XCloseDisplay(xDisplay);
  }
};

Napi::Value KeyboardLayoutManager::GetCurrentKeyboardLayout(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();

  XkbRF_VarDefsRec vdr;
  char *tmp = NULL;
  if (XkbRF_GetNamesProp(this->xDisplay, &tmp, &vdr) && vdr.layout) {
    XkbStateRec xkbState;
    XkbGetState(this->xDisplay, XkbUseCoreKbd, &xkbState);
    if (vdr.variant) {
      return Napi::String::New(env, std::string(vdr.layout) + "," + std::string(vdr.variant) + " [" + std::to_string(xkbState.group) + "]");
    } else {
      return Napi::String::New(env, std::string(vdr.layout) + " [" + std::to_string(xkbState.group) + "]");
    }
  } else {
    return env.Null();
  }
}

Napi::Value KeyboardLayoutManager::GetCurrentKeyboardLanguage(const Napi::CallbackInfo& info) {
  return GetCurrentKeyboardLayout(info);
}

Napi::Value KeyboardLayoutManager::GetInstalledKeyboardLanguages(const Napi::CallbackInfo& info) {
  return info.Env().Undefined();
}

struct KeycodeMapEntry {
  uint xkbKeycode;
  const char *dom3Code;
};

#define USB_KEYMAP_DECLARATION static const KeycodeMapEntry keyCodeMap[] =
#define USB_KEYMAP(usb, evdev, xkb, win, mac, code, id) {xkb, code}

#include "keycode_converter_data.inc"

Napi::Value CharacterForNativeCode(Napi::Env env, XIC xInputContext, XKeyEvent *keyEvent, uint xkbKeycode, uint state) {
  keyEvent->keycode = xkbKeycode;
  keyEvent->state = state;

  if (xInputContext) {
    wchar_t characters[2];
    int count = XwcLookupString(xInputContext, keyEvent, characters, 2, NULL, NULL);
    if (count > 0 && !std::iswcntrl(characters[0])) {
      return Napi::String::New(env, reinterpret_cast<const char16_t *>(characters), static_cast<size_t>(count));
    } else {
      return env.Null();
    }
  } else {
    // Graceful fallback for systems where no window is open or no input context
    // can be found.
    char characters[2];
    int count = XLookupString(keyEvent, characters, 2, NULL, NULL);
    if (count > 0 && !std::iscntrl(characters[0])) {
      return Napi::String::New(env, reinterpret_cast<const char16_t *>(characters), static_cast<size_t>(count));
    } else {
      return env.Null();
    }
  }
}

Napi::Value KeyboardLayoutManager::GetCurrentKeymap(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  Napi::Object result = Napi::Object::New(env);

  // Clear cached keymap
  XMappingEvent eventMap = {MappingNotify, 0, false, this->xDisplay, 0, MappingKeyboard, 0, 0};
  XRefreshKeyboardMapping(&eventMap);

  XkbStateRec xkbState;
  XkbGetState(this->xDisplay, XkbUseCoreKbd, &xkbState);
  uint keyboardBaseState = 0x0000;
  if (xkbState.group == 1) {
    keyboardBaseState = 0x2000;
  } else if (xkbState.group == 2) {
    keyboardBaseState = 0x4000;
  }

  // Set up an event to reuse across CharacterForNativeCode calls
  XEvent event;
  memset(&event, 0, sizeof(XEvent));
  XKeyEvent* keyEvent = &event.xkey;
  keyEvent->display = this->xDisplay;
  keyEvent->type = KeyPress;

  size_t keyCodeMapSize = sizeof(keyCodeMap) / sizeof(keyCodeMap[0]);
  for (size_t i = 0; i < keyCodeMapSize; i++) {
    const char *dom3Code = keyCodeMap[i].dom3Code;
    uint xkbKeycode = keyCodeMap[i].xkbKeycode;

    if (dom3Code && xkbKeycode > 0x0000) {
      Napi::Value unmodified = CharacterForNativeCode(env, this->xInputContext, keyEvent, xkbKeycode, keyboardBaseState);
      Napi::Value withShift = CharacterForNativeCode(env, this->xInputContext, keyEvent, xkbKeycode, keyboardBaseState | ShiftMask);

      if (unmodified.IsString() || withShift.IsString()) {
        Napi::Object entry = Napi::Object::New(env);
        entry.Set("unmodified", unmodified);
        entry.Set("withShift", withShift);
        result.Set(dom3Code, entry);
      }
    }
  }

  return result;
}
