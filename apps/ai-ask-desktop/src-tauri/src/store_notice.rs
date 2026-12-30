//! Store 的原始事件带有整个值。便签保存在一个数组中，逐窗口注入完整 JSON
//! 会让 WebView2 在频繁保存时积累大量脚本。只向页面传递资源标识和键名。

use tauri::{Emitter, Listener};

#[derive(serde::Deserialize, serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct StoreChange {
    resource_id: u32,
    key: String,
}

pub fn listen(app: &tauri::AppHandle) {
    let target = app.clone();
    app.listen("store://change", move |event| {
        // 不在 Store 写锁内回读数据，所有窗口仍从各自的 Store 读取最新值。
        if let Ok(change) = serde_json::from_str::<StoreChange>(event.payload()) {
            if let Err(error) = target.emit("app-store-changed", change) {
                log::warn!("Could not notify store listeners: {error}");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::StoreChange;
    use serde_json::json;

    #[test]
    fn forwards_only_the_changed_store_and_key() {
        let original = json!({
            "resourceId": 7, "key": "desktop_notes", "path": "config.json",
            "value": [{"id": "fixture", "content": "test".repeat(10_000)}], "exists": true
        });
        let notice: StoreChange = serde_json::from_str(&original.to_string()).unwrap();
        assert_eq!(
            serde_json::to_value(notice).unwrap(),
            json!({"resourceId": 7, "key": "desktop_notes"})
        );
        let deleted = json!({"resourceId":7,"key":"note_bounds_x","exists":false,"value":null});
        assert!(serde_json::from_value::<StoreChange>(deleted).is_ok());
        assert!(serde_json::from_value::<StoreChange>(json!({"key":"desktop_notes"})).is_err());
    }
}
