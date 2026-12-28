//! WebView2 的加载完成事件也会在浏览器错误页触发。只允许重试首次联网失败的站点。

use std::sync::{Arc, Mutex};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, NavigationCompletedEventHandler};

#[derive(Clone, Copy, Default, PartialEq)]
enum State {
    #[default]
    Pending,
    Failed,
    Retrying,
    Exhausted,
    Finished,
}

#[derive(Clone, Default)]
pub(super) struct InitialLoad(Arc<Mutex<State>>);

impl InitialLoad {
    pub(super) fn observe(child: &tauri::Webview, failed: impl Fn() + Send + 'static) -> Self {
        let state = Self::default();
        let observer = state.clone();
        if let Err(error) = child.with_webview(move |view| {
            let handler = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
                    // 事件参数只在 WebView2 的 UI 线程回调中使用。
                    unsafe { args.WebErrorStatus(&mut status)? };
                    observer.completed(status);
                    if status != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED
                        && observer.failed()
                    {
                        failed();
                    }
                }
                Ok(())
            }));
            let mut token = 0;
            // 监听器与当前子窗口同生命周期，不捕获窗口或控制器。
            let result = unsafe {
                view.controller()
                    .CoreWebView2()
                    .and_then(|core| core.add_NavigationCompleted(&handler, &mut token))
            };
            if let Err(error) = result {
                log::warn!("Failed to observe initial navigation: {error}");
            }
        }) {
            log::warn!("Failed to access native webview: {error}");
        }
        state
    }

    fn completed(&self, status: COREWEBVIEW2_WEB_ERROR_STATUS) {
        let Ok(mut state) = self.0.lock() else { return };
        // 首次成功后不再接管后续跳转，防止刷新登录、会话或已输入的内容。
        if *state == State::Finished || status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
            return;
        }
        *state = match status {
            COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT
            | COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED
            | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE
            | COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED
            | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET
            | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED
            | COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => match *state {
                State::Pending | State::Failed => State::Failed,
                _ => State::Exhausted,
            },
            _ => State::Finished,
        };
    }

    pub(super) fn failed(&self) -> bool {
        self.0
            .lock()
            .is_ok_and(|state| matches!(*state, State::Failed | State::Exhausted))
    }

    pub(super) fn begin_retry(&self) -> bool {
        let Ok(mut state) = self.0.lock() else {
            return false;
        };
        if *state != State::Failed {
            return false;
        }
        *state = State::Retrying;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_retries_an_initial_network_failure_once() {
        let load = InitialLoad::default();
        assert!(!load.begin_retry());
        load.completed(COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED);
        assert!(load.failed());
        assert!(load.begin_retry());
        load.completed(COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT);
        assert!(load.failed());
        assert!(!load.begin_retry());
    }

    #[test]
    fn never_reloads_an_existing_document_or_certificate_prompt() {
        for status in [
            COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN,
            COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED,
        ] {
            let load = InitialLoad::default();
            load.completed(status);
            load.completed(COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED);
            assert!(!load.failed());
            assert!(!load.begin_retry());
        }
    }
}
