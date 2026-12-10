#ifndef SRC_KEYBORD_LAYOUT_OBSERVER_H_
#define SRC_KEYBORD_LAYOUT_OBSERVER_H_

#include <napi.h>

#if !defined(_WIN32)
#include <uv.h>
#endif // !_WIN32

#if defined(__linux__) || defined(__FreeBSD__)
#include <X11/Xlib.h>
#endif // __linux__ || __FreeBSD__

#if defined(__APPLE__)
struct LayoutChangeNotifier;
#endif // __APPLE__

class KeyboardLayoutManager : public Napi::ObjectWrap<KeyboardLayoutManager> {
 public:
  static Napi::Object Init(Napi::Env env, Napi::Object exports);

  KeyboardLayoutManager(const Napi::CallbackInfo& info);
  ~KeyboardLayoutManager();

  Napi::Value GetCurrentKeyboardLayout(const Napi::CallbackInfo& info);
  Napi::Value GetCurrentKeyboardLanguage(const Napi::CallbackInfo& info);
  Napi::Value GetInstalledKeyboardLanguages(const Napi::CallbackInfo& info);
  Napi::Value GetCurrentKeymap(const Napi::CallbackInfo& info);

 private:
#if !defined(_WIN32)
  static void OnEnvironmentCleanup(void* manager);
  void StopObservingLayoutChanges();

  Napi::Env env;
  bool isObservingLayoutChanges = false;
#endif

#if defined(__APPLE__)
  void StartPumpingMainRunLoop();

  LayoutChangeNotifier* layoutChangeNotifier = nullptr;
  uv_timer_t* mainRunLoopPump = nullptr;
#endif

#if defined(__linux__) || defined(__FreeBSD__)
  struct XEventWatcher;

  Napi::ThreadSafeFunction layoutChangedCallback;

  static void OnXConnectionReadable(uv_poll_t* connectionPoll, int status, int events);
  static void OnEventLoopChecked(uv_check_t* queueCheck);
  static void OnWatcherHandleClosed(uv_handle_t* handle);
  void StartObservingLayoutChanges(Napi::Function callback);
  void DispatchXEvents(int queueMode);

  Display *xDisplay;
  XIC xInputContext;
  XIM xInputMethod;
  int xkbEventType = 0;
  XEventWatcher* xEventWatcher = nullptr;
#endif
};

#endif  // SRC_KEYBORD_LAYOUT_OBSERVER_H_
