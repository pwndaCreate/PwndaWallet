//! WebView2 process-failure recovery: reload a window whose renderer died.
//!
//! ## What happened (2026-10-18)
//!
//! A 13.5 h session ended with the wallet window black and the BasicSwap
//! console white, and the wallet window could not be dragged. Both renderers
//! were already gone: `mem-native-*.jsonl` lists the renderer pids and they
//! drop out at 03:52 (wallet) and 06:03 (console) while the main process,
//! sidecars and miner carried on; Crashpad wrote a dump for each
//! (`EBWebView/Crashpad/reports`). Nothing in the app noticed:
//!
//! * wry registers no `ProcessFailed` handler, so a dead renderer leaves the
//!   native window up over an empty page forever;
//! * `mem_guard` reloads through `window.eval(...)`, which needs a live
//!   renderer, so it cannot revive a dead one either;
//! * the main window is `decorations: false`, and its only drag region is a DOM
//!   element (`data-tauri-drag-region` in `TitleBar.tsx`). No DOM, no drag.
//!
//! ## What this does
//!
//! Registers `ICoreWebView2::add_ProcessFailed` on every webview window (a
//! 5 s watcher, so a console window created later, or re-created after being
//! closed, is picked up). Every failure is logged with its kind, reason and
//! exit code and appended to `webview-process-failed.jsonl` next to the other
//! logs. A render-process exit is answered with `Reload()`, the documented
//! recovery, at most [`MAX_RELOADS`] times per [`WINDOW`] per window so a page
//! that crashes on load cannot loop. The reload comes from the browser
//! process, so it works when the renderer cannot run script.
//!
//! A reloaded wallet window lands on the unlock screen: the unlocked state
//! lived in the dead renderer. Mining and the swap node are backend-owned and
//! keep running.
//!
//! Disable with `PWNDA_WEBVIEW_RECOVERY=0`. Windows-only; a no-op elsewhere.
//! See `wiki/concepts/webview2-renderer-crashes.md`.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

/// Reloads allowed per window inside [`WINDOW`]. A third crash in ten minutes
/// is a page that cannot stay up; reloading it again only hides that.
const MAX_RELOADS: usize = 3;
const WINDOW: Duration = Duration::from_secs(10 * 60);

/// `COREWEBVIEW2_PROCESS_FAILED_KIND`, by its raw value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
enum FailureKind {
    BrowserExited,
    RenderExited,
    RenderUnresponsive,
    FrameRenderExited,
    UtilityExited,
    SandboxHelperExited,
    GpuExited,
    Other(i32),
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
impl FailureKind {
    fn from_raw(raw: i32) -> Self {
        match raw {
            0 => Self::BrowserExited,
            1 => Self::RenderExited,
            2 => Self::RenderUnresponsive,
            3 => Self::FrameRenderExited,
            4 => Self::UtilityExited,
            5 => Self::SandboxHelperExited,
            6 => Self::GpuExited,
            n => Self::Other(n),
        }
    }

    fn name(self) -> String {
        match self {
            Self::BrowserExited => "browser-exited".into(),
            Self::RenderExited => "render-exited".into(),
            Self::RenderUnresponsive => "render-unresponsive".into(),
            Self::FrameRenderExited => "frame-render-exited".into(),
            Self::UtilityExited => "utility-exited".into(),
            Self::SandboxHelperExited => "sandbox-helper-exited".into(),
            Self::GpuExited => "gpu-exited".into(),
            Self::Other(n) => format!("other-{n}"),
        }
    }

    /// Only the page's own renderer is answered with a reload. A GPU or
    /// utility process is respawned by WebView2 itself; an unresponsive
    /// renderer may recover (and the user can still be mid-action); a frame
    /// renderer is an iframe, not the window; a dead browser process takes
    /// every window with it and no reload can reach it.
    fn should_reload(self) -> bool {
        self == Self::RenderExited
    }
}

/// `COREWEBVIEW2_PROCESS_FAILED_REASON`, by its raw value.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn reason_name(raw: i32) -> &'static str {
    match raw {
        0 => "unexpected",
        1 => "unresponsive",
        2 => "terminated",
        3 => "crashed",
        4 => "launch-failed",
        5 => "out-of-memory",
        6 => "profile-deleted",
        _ => "unknown",
    }
}

/// Per-window reload budget.
#[derive(Default)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
struct RecoveryLimiter {
    recent: HashMap<String, VecDeque<Instant>>,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
impl RecoveryLimiter {
    /// Whether `label` may be reloaded now; records the attempt when it may.
    fn allow(&mut self, label: &str, now: Instant) -> bool {
        let q = self.recent.entry(label.to_string()).or_default();
        while q.front().is_some_and(|t| now.duration_since(*t) >= WINDOW) {
            q.pop_front();
        }
        if q.len() >= MAX_RELOADS {
            return false;
        }
        q.push_back(now);
        true
    }
}

/// One line of `webview-process-failed.jsonl`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn record_line(
    t_ms: u128,
    label: &str,
    kind: FailureKind,
    reason: Option<i32>,
    exit_code: Option<i32>,
    description: &str,
    action: &str,
) -> String {
    serde_json::json!({
        "t": t_ms as u64,
        "window": label,
        "kind": kind.name(),
        "reason": reason.map(reason_name),
        "exitCode": exit_code.map(|c| format!("0x{:08X}", c as u32)),
        "process": description,
        "action": action,
    })
    .to_string()
}

#[cfg(target_os = "windows")]
pub fn attach(app: &tauri::AppHandle) {
    if matches!(
        std::env::var("PWNDA_WEBVIEW_RECOVERY").as_deref(),
        Ok("0") | Ok("false") | Ok("off")
    ) {
        eprintln!("[webview-recovery] disabled via PWNDA_WEBVIEW_RECOVERY");
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move { watch(app).await });
}

#[cfg(not(target_os = "windows"))]
pub fn attach(_app: &tauri::AppHandle) {
    // WebView2-only: the renderer crashes this answers were seen on WebView2.
}

#[cfg(target_os = "windows")]
async fn watch(app: tauri::AppHandle) {
    use std::sync::{Arc, Mutex};
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2ProcessFailedEventArgs2;
    use windows_core::Interface;

    // label -> raw CoreWebView2 pointer the handler is registered on. A window
    // closed and re-created under the same label has a new pointer, so it is
    // registered again.
    let attached: Arc<Mutex<HashMap<String, usize>>> = Arc::default();
    let limiter: Arc<Mutex<RecoveryLimiter>> = Arc::default();

    loop {
        for (label, win) in app.webview_windows() {
            let (app, attached, limiter) = (app.clone(), attached.clone(), limiter.clone());
            let _ = win.with_webview(move |webview| {
                // SAFETY: runs on the UI thread inside with_webview, as
                // WebView2 requires; every COM failure just skips this window
                // until the next pass.
                unsafe {
                    let Ok(core) = webview.controller().CoreWebView2() else { return };
                    let raw = core.as_raw() as usize;
                    {
                        let mut seen = attached.lock().unwrap();
                        if seen.get(&label) == Some(&raw) {
                            return;
                        }
                        seen.insert(label.clone(), raw);
                    }
                    let handler = webview2_com::ProcessFailedEventHandler::create(Box::new({
                        let (app, label, limiter) = (app.clone(), label.clone(), limiter.clone());
                        move |_sender, args| {
                            let Some(args) = args else { return Ok(()) };
                            let mut kind_raw = Default::default();
                            let _ = args.ProcessFailedKind(&mut kind_raw);
                            let kind = FailureKind::from_raw(kind_raw.0);
                            let (mut reason, mut exit_code, mut description) =
                                (None, None, String::new());
                            if let Ok(a2) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                                let mut r = Default::default();
                                if a2.Reason(&mut r).is_ok() {
                                    reason = Some(r.0);
                                }
                                let mut c = 0i32;
                                if a2.ExitCode(&mut c).is_ok() {
                                    exit_code = Some(c);
                                }
                                let mut d = windows_core::PWSTR::null();
                                if a2.ProcessDescription(&mut d).is_ok() && !d.is_null() {
                                    description = webview2_com::take_pwstr(d);
                                }
                            }
                            on_failure(&app, &label, &limiter, kind, reason, exit_code, &description);
                            Ok(())
                        }
                    }));
                    let mut token = 0i64;
                    if core.add_ProcessFailed(&handler, &mut token).is_err() {
                        attached.lock().unwrap().remove(&label);
                    }
                }
            });
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

#[cfg(target_os = "windows")]
fn on_failure(
    app: &tauri::AppHandle,
    label: &str,
    limiter: &std::sync::Arc<std::sync::Mutex<RecoveryLimiter>>,
    kind: FailureKind,
    reason: Option<i32>,
    exit_code: Option<i32>,
    description: &str,
) {
    let reload = kind.should_reload() && limiter.lock().unwrap().allow(label, Instant::now());
    let action = if reload {
        "reload"
    } else if kind.should_reload() {
        "gave-up"
    } else {
        "none"
    };
    let t_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let line = record_line(t_ms, label, kind, reason, exit_code, description, action);
    eprintln!("[webview-recovery] {line}");
    persist(app, &line);

    if reload {
        let (app, label) = (app.clone(), label.to_string());
        tauri::async_runtime::spawn(async move {
            // Let the failure event unwind before navigating the same webview.
            tokio::time::sleep(Duration::from_millis(750)).await;
            use tauri::Manager;
            if let Some(win) = app.get_webview_window(&label) {
                let _ = win.with_webview(|webview| {
                    // SAFETY: UI thread, inside with_webview.
                    unsafe {
                        if let Ok(core) = webview.controller().CoreWebView2() {
                            let _ = core.Reload();
                        }
                    }
                });
                eprintln!("[webview-recovery] reloaded window '{label}'");
            }
        });
    } else if action == "gave-up" {
        eprintln!(
            "[webview-recovery] window '{label}' lost its renderer {MAX_RELOADS} times in {} min; not reloading it again",
            WINDOW.as_secs() / 60
        );
    }
}

#[cfg(target_os = "windows")]
fn persist(app: &tauri::AppHandle, line: &str) {
    use std::io::Write;
    use tauri::Manager;
    let Ok(dir) = app.path().app_log_dir() else { return };
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("webview-process-failed.jsonl"))
    {
        let _ = writeln!(f, "{line}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_pages_own_renderer_is_reloaded() {
        // 2026-10-18: both dead renderers were kind 1. Everything else is
        // either respawned by WebView2 or cannot be fixed by a reload.
        assert!(FailureKind::from_raw(1).should_reload());
        for raw in [0, 2, 3, 4, 5, 6, 7, 8, 9, 42] {
            assert!(!FailureKind::from_raw(raw).should_reload(), "kind {raw}");
        }
    }

    #[test]
    fn raw_values_match_the_webview2_enums() {
        assert_eq!(FailureKind::from_raw(1).name(), "render-exited");
        assert_eq!(FailureKind::from_raw(6).name(), "gpu-exited");
        assert_eq!(FailureKind::from_raw(9).name(), "other-9");
        assert_eq!(reason_name(3), "crashed");
        assert_eq!(reason_name(5), "out-of-memory");
        assert_eq!(reason_name(99), "unknown");
    }

    #[test]
    fn a_page_that_crashes_on_load_is_not_reloaded_forever() {
        let mut l = RecoveryLimiter::default();
        let t0 = Instant::now();
        for i in 0..MAX_RELOADS {
            assert!(l.allow("main", t0 + Duration::from_secs(i as u64)), "reload {i}");
        }
        assert!(!l.allow("main", t0 + Duration::from_secs(30)), "fourth inside the window");
        // The other window has its own budget.
        assert!(l.allow("bsx-console", t0 + Duration::from_secs(30)));
        // Once the oldest attempt ages out the budget opens again.
        assert!(l.allow("main", t0 + WINDOW + Duration::from_secs(1)));
    }

    #[test]
    fn the_record_carries_what_the_next_investigation_greps_for() {
        let line = record_line(
            1_792_000_000_000,
            "main",
            FailureKind::RenderExited,
            Some(3),
            Some(-2147483645),
            "Renderer",
            "reload",
        );
        let v: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["window"], "main");
        assert_eq!(v["kind"], "render-exited");
        assert_eq!(v["reason"], "crashed");
        // 0x80000003 is the breakpoint code both 2026-10-18 and 2026-09-19
        // renderer dumps carried; a signed decimal would not be greppable.
        assert_eq!(v["exitCode"], "0x80000003");
        assert_eq!(v["action"], "reload");
    }
}
