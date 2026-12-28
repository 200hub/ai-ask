//! 在调用线程创建有超时限制的 Windows UI 自动化客户端。
use windows::{
    core::Result,
    Win32::{
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_MULTITHREADED,
        },
        UI::Accessibility::{CUIAutomation8, IUIAutomation2},
    },
};

const CALL_TIMEOUT_MS: u32 = 250;

struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        // 仅在本线程成功初始化后调用，先释放查询中使用的接口。
        unsafe { CoUninitialize() }
    }
}

pub(crate) fn with_automation<T>(query: impl FnOnce(&IUIAutomation2) -> Result<T>) -> Result<T> {
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let _apartment = Apartment;
        // 旧 CUIAutomation 不一定支持超时接口。无法设置时交由调用方回退。
        let ui: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        ui.SetConnectionTimeout(CALL_TIMEOUT_MS)?;
        ui.SetTransactionTimeout(CALL_TIMEOUT_MS)?;
        query(&ui)
    }
}

#[test]
fn client_enforces_both_timeouts_before_querying_any_window() {
    let timeouts =
        with_automation(|ui| unsafe { Ok((ui.ConnectionTimeout()?, ui.TransactionTimeout()?)) })
            .unwrap();
    assert_eq!(timeouts, (250, 250));
}
