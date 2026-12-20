//! 改编自 Hai beta.35 桌面更新模板；Tauri 官方插件负责版本、下载、验签和安装。

use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, Manager, Resource, ResourceId, Webview};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::proxy::{custom_proxy_url, ProxyTestConfig};

const RELEASE_ROOT: &str = "https://github.com/200hub/ai-ask/releases/download/";
const MIRROR: &str = "https://gh-proxy.com/";
const PRIMARY_TIMEOUT: Duration = Duration::from_secs(6);

/// 两条线路串行尝试，主站明确返回「已是最新版」时不请求第三方。
async fn try_sources<T, F, Fut>(
    stage: &str,
    backup: Option<tauri::Url>,
    request: F,
) -> Result<T, Error>
where
    F: Fn(Option<tauri::Url>) -> Fut,
    Fut: std::future::Future<Output = Result<T, Error>>,
{
    match (request(None).await, backup) {
        (Err(error), Some(url)) => {
            safe_update_error(stage, &error);
            request(Some(url)).await
        }
        (result, _) => result,
    }
}

/// 仅代理本项目的公开发布文件。自定义源、凭据、查询参数和跳转后的临时地址均不转发。
fn mirror_url(url: &tauri::Url) -> Option<tauri::Url> {
    let path = url.as_str().strip_prefix(RELEASE_ROOT)?;
    let (tag, asset) = path.split_once('/')?;
    if url.query().is_some()
        || url.fragment().is_some()
        || tag.is_empty()
        || asset.is_empty()
        || asset.contains('/')
    {
        return None;
    }
    tauri::Url::parse(&format!("{MIRROR}{url}")).ok()
}

#[derive(Default)]
struct DesktopUpdater {
    operation: tokio::sync::Mutex<()>,
}

fn safe_update_error(stage: &str, error: &Error) -> String {
    let kind = match error {
        Error::Reqwest(error) if error.is_timeout() => "network-timeout",
        Error::Reqwest(error) if error.is_connect() => "network-connect",
        Error::Reqwest(error) if error.is_redirect() => "network-redirect",
        Error::Reqwest(_) => "network-request",
        Error::Io(_) => "io",
        Error::Serialization(_) => "manifest-json",
        Error::Minisign(_) => "signature",
        Error::SignedVersionMismatch { .. } => "signed-version-mismatch",
        Error::MissingSignedVersion => "missing-signed-version",
        Error::ReleaseNotFound => "release-not-found",
        Error::InvalidUpdaterFormat => "package-format",
        Error::Network(_) => "http-response",
        Error::InsecureTransportProtocol => "insecure-transport",
        _ => "updater-configuration",
    };
    let status = match error {
        Error::Reqwest(error) => error.status().map(|status| status.as_u16()),
        Error::Network(message) => message.split_whitespace().find_map(|word| {
            word.parse::<u16>()
                .ok()
                .filter(|status| (100..600).contains(status))
        }),
        _ => None,
    };
    let io_kind = match error {
        Error::Io(error) => Some(error.kind()),
        _ => None,
    };
    log::warn!("Signed desktop update failed: stage={stage} kind={kind} status={status:?} io_kind={io_kind:?}");
    format!("Desktop update {stage} failed ({kind})")
}

/// 发布构建固定信任根；开发包和没有配置真实公钥的包不发更新网络请求。
pub fn init(app: &AppHandle) -> tauri::Result<()> {
    if cfg!(dev)
        || cfg!(debug_assertions)
        || !supports_updater_bundle()
        || !valid_updater_config(app.config().plugins.0.get("updater"))
    {
        return Ok(());
    }
    app.plugin(
        tauri_plugin_updater::Builder::new()
            .default_version_comparator(|current, release| {
                release.version.cmp_precedence(&current).is_gt()
            })
            .build(),
    )?;
    app.manage(DesktopUpdater::default());
    Ok(())
}

fn valid_updater_config(value: Option<&serde_json::Value>) -> bool {
    let Some(config) = value.and_then(|value| {
        serde_json::from_value::<tauri_plugin_updater::Config>(value.clone()).ok()
    }) else {
        return false;
    };
    if !config.require_signed_version
        || config.allow_downgrades
        || config.dangerous_insecure_transport_protocol
        || config.dangerous_accept_invalid_certs
        || config.dangerous_accept_invalid_hostnames
        || config.endpoints.is_empty()
        || config
            .endpoints
            .iter()
            .any(|url| !trusted_url(url) || url.query().is_some() || url.fragment().is_some())
    {
        return false;
    }
    let Ok(decoded) = STANDARD.decode(config.pubkey) else {
        return false;
    };
    std::str::from_utf8(&decoded).is_ok_and(|key| minisign_verify::PublicKey::decode(key).is_ok())
}

fn trusted_url(url: &tauri::Url) -> bool {
    url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
}

fn supports_updater_bundle() -> bool {
    use tauri::utils::{config::BundleType, platform::bundle_type};
    match bundle_type() {
        #[cfg(target_os = "windows")]
        Some(BundleType::Nsis | BundleType::Msi) => true,
        #[cfg(target_os = "macos")]
        Some(BundleType::App) => true,
        #[cfg(target_os = "linux")]
        Some(BundleType::AppImage) => tauri::Env::default()
            .appimage
            .is_some_and(|path| std::path::Path::new(&path).is_file()),
        _ => false,
    }
}

#[tauri::command]
pub fn desktop_update_configured(webview: Webview) -> bool {
    webview.label() == "main" && webview.try_state::<DesktopUpdater>().is_some()
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum DesktopUpdateCheck {
    Available { update: DesktopUpdateMetadata },
    Current,
    Unavailable,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateMetadata {
    rid: ResourceId,
    current_version: String,
    version: String,
    body: Option<String>,
    raw_json: serde_json::Value,
}

#[tauri::command]
pub async fn desktop_update_check(
    webview: Webview,
    proxy: Option<ProxyTestConfig>,
) -> Result<DesktopUpdateCheck, String> {
    if webview.label() != "main" {
        return Err("Desktop updates are only available from the main window".into());
    }
    if !desktop_update_configured(webview.clone()) {
        return Ok(DesktopUpdateCheck::Unavailable);
    }
    let state = webview.state::<DesktopUpdater>();
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Desktop update operation is already running")?;
    let proxy = match &proxy {
        None => None,
        Some(config) if config.proxy_type == "system" => None,
        Some(config) if config.proxy_type == "custom" => Some(custom_proxy_url(config)?),
        _ => return Err("Unsupported proxy type".into()),
    };
    let backup = webview
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config["endpoints"][0].as_str())
        .and_then(|endpoint| tauri::Url::parse(endpoint).ok())
        .and_then(|url| mirror_url(&url));
    let check = |endpoint: Option<tauri::Url>| {
        let mut builder = webview
            .updater_builder()
            .timeout(if endpoint.is_some() {
                Duration::from_secs(15)
            } else {
                PRIMARY_TIMEOUT
            })
            .configure_client(|client| {
                client
                    .https_only(true)
                    .redirect(reqwest::redirect::Policy::custom(|hop| {
                        let url = hop.url();
                        if hop.previous().len() < 5
                            && trusted_url(url)
                            && url.port().is_none()
                            && matches!(
                                url.host_str(),
                                Some(
                                    "github.com"
                                        | "release-assets.githubusercontent.com"
                                        | "objects.githubusercontent.com"
                                        | "gh-proxy.com"
                                )
                            )
                        {
                            hop.follow()
                        } else {
                            hop.error("Untrusted update redirect")
                        }
                    }))
            })
            // Windows 官方插件在启动安装器前会同步清理应用。失败时仍要保留可操作的应用。
            // 本适配器提前完成全部编辑窗口的异步保存，由进程退出/重启释放原生资源。
            .on_before_exit(|| {});
        if let Some(proxy) = &proxy {
            builder = builder.proxy(proxy.clone());
        }
        async move {
            if let Some(url) = endpoint {
                builder = builder.endpoints(vec![url])?;
            }
            let candidate = builder.build()?.check().await?;
            // 备选站只能返回 GitHub 原始发布路径，不能指定另一个下载主机。
            if let Some(update) = &candidate {
                let tag = update.version.replace('+', "%2B");
                if mirror_url(&update.download_url).is_none()
                    || !update
                        .download_url
                        .as_str()
                        .starts_with(&format!("{RELEASE_ROOT}v{tag}/"))
                {
                    return Err(Error::InvalidUpdaterFormat);
                }
            }
            Ok(candidate)
        }
    };
    // 插件的多地址循环在收到非 JSON 的拦截页时会提前返回，分别检查以覆盖这种失败。
    let update = match try_sources("primary-check", backup, check).await {
        Ok(Some(update)) => update,
        Ok(None) => return Ok(DesktopUpdateCheck::Current),
        Err(Error::TargetNotFound(_) | Error::TargetsNotFound(_)) => {
            return Ok(DesktopUpdateCheck::Unavailable)
        }
        Err(error) => return Err(safe_update_error("check", &error)),
    };
    let metadata = DesktopUpdateMetadata {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        body: update.body.clone(),
        raw_json: serde_json::json!({}),
        rid: webview.resources_table().add(update),
    };
    Ok(DesktopUpdateCheck::Available { update: metadata })
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data")]
pub enum DownloadEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        content_length: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Progress {
        chunk_length: usize,
    },
    Finished,
}

struct DownloadedUpdate {
    update: Update,
    bytes: Vec<u8>,
}
impl Resource for DownloadedUpdate {}

/// 主站持续十秒不足 64 KiB/s 或没有首包时，取消旧请求并重新下载。
async fn slow_transfer(received: &std::sync::atomic::AtomicUsize, interval: Duration) {
    loop {
        tokio::time::sleep(interval).await;
        let bytes = received.swap(0, std::sync::atomic::Ordering::Relaxed);
        if bytes < (interval.as_secs_f64() * 65536.0) as usize {
            return;
        }
    }
}

/// 每条线路独立验签。首次收到数据时重置显示进度。
async fn download_package(
    update: &Update,
    on_event: &Channel<DownloadEvent>,
    watch_speed: bool,
) -> Result<Vec<u8>, Error> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let received = AtomicUsize::new(0);
    let mut started = false;
    let download = update.download(
        |chunk_length, content_length| {
            if !started {
                started = true;
                let _ = on_event.send(DownloadEvent::Started { content_length });
            }
            received.fetch_add(chunk_length, Ordering::Relaxed);
            let _ = on_event.send(DownloadEvent::Progress { chunk_length });
        },
        || {},
    );
    tokio::select! {
        result = download => result,
        _ = slow_transfer(&received, Duration::from_secs(10)), if watch_speed => Err(Error::Network("Slow primary download".into())),
    }
}

#[tauri::command]
pub async fn desktop_update_download(
    webview: Webview,
    rid: ResourceId,
    on_event: Channel<DownloadEvent>,
) -> Result<ResourceId, String> {
    if !desktop_update_configured(webview.clone()) {
        return Err("Desktop update download is unavailable".into());
    }
    let state = webview.state::<DesktopUpdater>();
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Desktop update operation is already running")?;
    let update = webview
        .resources_table()
        .get::<Update>(rid)
        .map_err(|_| "Desktop update resource is unavailable")?;
    let mut update = (*update).clone();
    update.timeout = Some(Duration::from_secs(300));
    let backup = mirror_url(&update.download_url);
    let watch_speed = backup.is_some();
    let bytes = try_sources("primary-download", backup, |url| {
        let mut attempt = update.clone();
        let primary = url.is_none();
        if let Some(url) = url {
            attempt.download_url = url;
        }
        let events = &on_event;
        async move { download_package(&attempt, events, primary && watch_speed).await }
    })
    .await
    .map_err(|error| safe_update_error("download", &error))?;
    // Finished 表示已通过官方签名及签名版本核验，不能提前将下载流结束视为可安装。
    let _ = on_event.send(DownloadEvent::Finished);
    Ok(webview
        .resources_table()
        .add(DownloadedUpdate { update, bytes }))
}

#[tauri::command]
pub async fn desktop_update_install(webview: Webview, rid: ResourceId) -> Result<(), String> {
    if !desktop_update_configured(webview.clone()) {
        return Err("Desktop update installation is unavailable".into());
    }
    let state = webview.state::<DesktopUpdater>();
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Desktop update operation is already running")?;
    let package = webview
        .resources_table()
        .get::<DownloadedUpdate>(rid)
        .map_err(|_| "Verified update package is unavailable")?;
    let permit = install_after_save(
        crate::shutdown::prepare_exit(webview.app_handle()),
        || async move {
            tauri::async_runtime::spawn_blocking(move || package.update.install(&package.bytes))
                .await
                .map_err(|_| {
                    log::warn!("Signed desktop update failed: stage=install kind=worker-join");
                    "Desktop update worker failed".to_string()
                })?
                .map_err(|error| safe_update_error("install", &error))
        },
    )
    .await?;
    let _ = webview.resources_table().close(rid);
    permit.restart();
    Ok(())
}

async fn install_after_save<P, S, I, F>(save: S, install: I) -> Result<P, String>
where
    S: std::future::Future<Output = Result<P, String>>,
    I: FnOnce() -> F,
    F: std::future::Future<Output = Result<(), String>>,
{
    let permit = save.await?;
    install().await?;
    Ok(permit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn slow_or_failed_primary_uses_one_backup_but_current_never_does() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let backup = tauri::Url::parse(MIRROR).unwrap();
        let calls = AtomicUsize::new(0);
        let current = try_sources("check", Some(backup.clone()), |source| async move {
            assert!(source.is_none());
            Ok(None::<Update>)
        })
        .await
        .unwrap();
        assert!(current.is_none());

        // 第一段速度足够，随后停滞。第二条线路也失败时不得无限重试。
        let received = AtomicUsize::new(8192);
        let result = try_sources("download", Some(backup.clone()), |url| {
            calls.fetch_add(1, Ordering::Relaxed);
            let received = &received;
            let backup = &backup;
            async move {
                if let Some(url) = url {
                    assert_eq!(&url, backup);
                    return Err::<(), _>(Error::ReleaseNotFound);
                }
                slow_transfer(received, Duration::from_millis(10)).await;
                Err(Error::Network("Slow primary download".into()))
            }
        })
        .await;
        assert!(matches!(result, Err(Error::ReleaseNotFound)));
        assert_eq!(calls.load(Ordering::Relaxed), 2);
    }

    #[tokio::test]
    async fn failed_editor_save_never_starts_the_installer() {
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let result =
            install_after_save(async { Err::<(), _>("disk full".to_string()) }, || async {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            })
            .await;
        assert_eq!(result.unwrap_err(), "disk full");
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn installer_failure_drops_the_exit_permit_and_preserves_the_running_app() {
        struct Permit(std::sync::Arc<std::sync::atomic::AtomicBool>);
        impl Drop for Permit {
            fn drop(&mut self) {
                self.0.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let cancelled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let result = install_after_save(async { Ok(Permit(cancelled.clone())) }, || async {
            Err("installer failed".into())
        })
        .await;
        assert!(result.is_err());
        assert!(cancelled.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[test]
    fn missing_or_placeholder_signing_configuration_is_not_enabled() {
        assert!(!valid_updater_config(None));
        for config in [
            serde_json::json!({}),
            serde_json::json!({"endpoints":["https://example.test/latest.json"],"pubkey":"REPLACE_WITH_PUBLIC_KEY_CONTENT","requireSignedVersion":true}),
        ] {
            assert!(!valid_updater_config(Some(&config)));
        }
    }

    #[test]
    fn committed_release_configuration_has_a_valid_signing_key_and_stable_feed() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &config["plugins"]["updater"];

        // 验证真实构建输入，避免只有 CI 临时覆盖包含可用的更新信任根。
        assert!(valid_updater_config(Some(updater)));
        assert_eq!(
            updater["endpoints"],
            serde_json::json!([
                "https://github.com/200hub/ai-ask/releases/download/desktop-updates/latest.json"
            ])
        );
        assert_eq!(config["bundle"]["createUpdaterArtifacts"], false);
    }

    #[test]
    fn only_public_release_files_are_routed_through_the_mirror() {
        for path in [
            "desktop-updates/latest.json",
            "v1.2.0/AI.Ask_1.2.0_x64-setup.exe",
        ] {
            let url = tauri::Url::parse(&format!("{RELEASE_ROOT}{path}")).unwrap();
            let backup = mirror_url(&url).unwrap();
            assert_eq!(backup.as_str(), format!("https://gh-proxy.com/{url}"));
            assert!(mirror_url(&backup).is_none());
        }
        for url in [
            "https://github.com/200hub/other/releases/download/v1/app.exe",
            "https://github.com/200hub/ai-ask/releases/download/v1/app.exe?token=value",
            "https://github.com/200hub/ai-ask/releases/download/v1/path/app.exe",
            "https://example.org/200hub/ai-ask/releases/download/v1/app.exe",
        ] {
            assert!(mirror_url(&tauri::Url::parse(url).unwrap()).is_none());
        }
    }

    #[test]
    fn download_sources_must_use_https_without_credentials() {
        assert!(trusted_url(
            &tauri::Url::parse("https://example.test/app.exe").unwrap()
        ));
        for value in [
            "http://example.test/app.exe",
            "https://user:secret@example.test/app.exe",
            "file:///tmp/app",
        ] {
            assert!(!trusted_url(&tauri::Url::parse(value).unwrap()));
        }
    }

    #[test]
    fn versions_use_semver_precedence_instead_of_build_metadata_ordering() {
        let current = semver::Version::parse("1.0.0+build.1").unwrap();
        let candidate = semver::Version::parse("1.0.0+build.2").unwrap();
        assert!(!candidate.cmp_precedence(&current).is_gt());
        assert!(semver::Version::parse("1.0.1-beta.1")
            .unwrap()
            .cmp_precedence(&current)
            .is_gt());
    }
}
