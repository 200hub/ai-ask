use std::{collections::HashMap, time::Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_store::StoreExt;
use tokio::sync::Mutex;

pub mod focus;
pub(crate) mod knowledge;

#[cfg(target_os = "windows")]
mod windows_desktop;
#[cfg(target_os = "windows")]
mod windows_displays;

const LABEL_PREFIX: &str = "desktop-note-";
const ROUTE: &str = "index.html#/sticky-note";
const WINDOW_TITLE: &str = "Sticky Note";
const MIN_WIDTH: f64 = 240.0;
const MIN_HEIGHT: f64 = 180.0;
const DEFAULT_WIDTH: f64 = 320.0;
const DEFAULT_HEIGHT: f64 = 280.0;
const DEFAULT_OFFSET: f64 = 120.0;
const REMOTE_DISPLAY_PREFIX: &str = "windows:rdp:";
const DISPLAY_SETTLE: std::time::Duration = std::time::Duration::from_millis(750);
const DISPLAY_CHECK_INTERVAL: std::time::Duration = std::time::Duration::from_millis(2500);
const CAPTURE_EVENT: &str = "desktop-note:capture-geometry";
const STORE_PATH: &str = "config.json";
const NOTES_KEY: &str = "desktop_notes";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNoteBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    monitor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preferred_monitor: Option<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    monitor_bounds: HashMap<String, NoteGeometry>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
struct NoteGeometry {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Default for NoteGeometry {
    fn default() -> Self {
        Self {
            x: DEFAULT_OFFSET,
            y: DEFAULT_OFFSET,
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
        }
    }
}

impl DesktopNoteBounds {
    fn geometry(&self) -> NoteGeometry {
        NoteGeometry {
            x: self.x,
            y: self.y,
            width: self.width,
            height: self.height,
        }
    }

    fn preferred_monitor(&self) -> Option<&str> {
        self.preferred_monitor
            .as_deref()
            .or(self.monitor.as_deref())
    }

    fn is_unassigned(&self) -> bool {
        self.monitor.is_none() && self.preferred_monitor.is_none() && self.monitor_bounds.is_empty()
    }

    fn record(&mut self, display: &Display, geometry: NoteGeometry, displays: &[Display]) {
        // Windows 的显示名称可能被重新分配，只有设备标识可以保留为首选屏幕。
        let usable_id = |id: &&str| !cfg!(target_os = "windows") || id.starts_with("windows:");
        let preferred = self
            .preferred_monitor()
            .filter(usable_id)
            .map(str::to_owned);
        if let Some(id) = self.monitor.as_deref().filter(usable_id) {
            let previous = self.geometry();
            self.monitor_bounds.entry(id.to_owned()).or_insert(previous);
        }
        let can_select_monitor = preferred
            .as_ref()
            .is_none_or(|id| displays.iter().any(|candidate| &candidate.id == id));
        self.preferred_monitor = if can_select_monitor {
            Some(display.id.clone())
        } else {
            preferred
        };
        self.monitor = Some(display.id.clone());
        self.monitor_bounds.insert(display.id.clone(), geometry);
        self.x = geometry.x;
        self.y = geometry.y;
        self.width = geometry.width;
        self.height = geometry.height;
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnsureDesktopNoteWindowPayload {
    note_id: String,
    bounds: DesktopNoteBounds,
    #[serde(default)]
    activate: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNoteIdPayload {
    note_id: String,
    #[serde(default)]
    wait_for_close: bool,
}

#[derive(Clone, Debug, PartialEq)]
struct Display {
    id: String,
    name: Option<String>,
    persistable: bool,
    remote: bool,
    position: PhysicalPosition<i32>,
    origin: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    scale: f64,
    primary: bool,
}

impl Display {
    fn new(
        monitor: Monitor,
        primary: Option<&Monitor>,
        identities: &HashMap<String, String>,
        remote: bool,
    ) -> Self {
        let work_area = monitor.work_area();
        let position = *monitor.position();
        let name = monitor.name().cloned();
        let identity = name
            .as_deref()
            .filter(|name| !name.is_empty())
            .and_then(|name| {
                let source = name.to_ascii_lowercase();
                if remote {
                    Some(format!("{REMOTE_DISPLAY_PREFIX}{source}"))
                } else {
                    identities.get(&source).cloned()
                }
            });
        #[cfg(target_os = "windows")]
        let identity = identity.or_else(|| {
            if remote {
                None
            } else {
                name.as_deref()
                    .and_then(windows_displays::fallback_monitor_identity)
            }
        });
        #[cfg(target_os = "windows")]
        let (id, persistable) = identity.map_or_else(
            || (format!("unidentified:{},{}", position.x, position.y), false),
            |id| (id, true),
        );
        #[cfg(not(target_os = "windows"))]
        let (id, persistable) = (
            identity
                .or_else(|| name.clone())
                .unwrap_or_else(|| format!("{},{}", position.x, position.y)),
            true,
        );
        Self {
            id,
            name,
            persistable,
            remote,
            position,
            origin: work_area.position,
            size: work_area.size,
            scale: monitor.scale_factor(),
            primary: primary.is_some_and(|primary| primary.position() == monitor.position()),
        }
    }

    fn matches_monitor(&self, monitor: &Monitor) -> bool {
        let work_area = monitor.work_area();
        self.position == *monitor.position()
            && self.name.as_ref() == monitor.name()
            && self.origin == work_area.position
            && self.size == work_area.size
            && self.scale == monitor.scale_factor()
    }

    fn logical_offset(&self, position: PhysicalPosition<i32>) -> (f64, f64) {
        (
            (f64::from(position.x) - f64::from(self.origin.x)) / self.scale,
            (f64::from(position.y) - f64::from(self.origin.y)) / self.scale,
        )
    }

    fn contains_point(&self, x: f64, y: f64) -> bool {
        let left = f64::from(self.origin.x);
        let top = f64::from(self.origin.y);
        x >= left
            && x < left + f64::from(self.size.width)
            && y >= top
            && y < top + f64::from(self.size.height)
    }
}

fn available_displays(app: &AppHandle) -> tauri::Result<Vec<Display>> {
    let primary = app.primary_monitor()?;
    #[cfg(target_os = "windows")]
    let remote = windows_displays::remote_session();
    #[cfg(not(target_os = "windows"))]
    let remote = false;
    #[cfg(target_os = "windows")]
    let identities = if remote {
        HashMap::new()
    } else {
        windows_displays::monitor_identities()
    };
    #[cfg(not(target_os = "windows"))]
    let identities = HashMap::new();
    let mut displays: Vec<_> = app
        .available_monitors()?
        .into_iter()
        .map(|monitor| Display::new(monitor, primary.as_ref(), &identities, remote))
        .filter(|display| {
            display.size.width > 0
                && display.size.height > 0
                && display.scale.is_finite()
                && display.scale > 0.0
        })
        .collect();
    displays.sort_by(|a, b| {
        (&a.id, &a.name, a.position.x, a.position.y).cmp(&(
            &b.id,
            &b.name,
            b.position.x,
            b.position.y,
        ))
    });
    displays.dedup();
    #[cfg(target_os = "windows")]
    disambiguate_windows_displays(&mut displays);
    Ok(displays)
}

#[cfg(any(target_os = "windows", test))]
fn disambiguate_windows_displays(displays: &mut [Display]) {
    let mut counts = HashMap::new();
    for display in displays.iter().filter(|display| display.persistable) {
        *counts.entry(display.id.clone()).or_insert(0) += 1;
    }
    // 两个显示源报告同一个设备路径时，仅用工作区回退，不写入这个档案。
    for display in displays {
        if counts.get(&display.id).is_some_and(|count| *count > 1) {
            display.persistable = false;
            display.id = format!("unidentified:{},{}", display.position.x, display.position.y);
        }
    }
}

fn finite(value: f64, default: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        default
    }
}

#[derive(Clone, Debug, PartialEq)]
struct PhysicalGeometry {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
}

impl PhysicalGeometry {
    fn matches_request(&self, requested: &Self) -> bool {
        self.position.x.abs_diff(requested.position.x) <= 1
            && self.position.y.abs_diff(requested.position.y) <= 1
            && self.size.width.abs_diff(requested.size.width) <= 1
            && self.size.height.abs_diff(requested.size.height) <= 1
    }
}

struct ResolvedGeometry<'a> {
    display: &'a Display,
    geometry: PhysicalGeometry,
}

fn window_geometry<'a>(
    bounds: &DesktopNoteBounds,
    displays: &'a [Display],
) -> Option<ResolvedGeometry<'a>> {
    let primary = displays
        .iter()
        .find(|display| display.primary)
        .or_else(|| displays.first())?;
    let active = |id: &str| {
        displays
            .iter()
            .find(|display| display.persistable && display.id == id)
    };
    let latest = bounds.monitor.as_deref().and_then(active);
    let alternate = || {
        if primary.remote || bounds.preferred_monitor().is_none() {
            return None;
        }
        latest.filter(|display| !display.primary).or_else(|| {
            displays.iter().find(|display| {
                display.persistable
                    && !display.primary
                    && bounds.monitor_bounds.contains_key(&display.id)
            })
        })
    };
    let display = bounds
        .preferred_monitor()
        .and_then(active)
        .or_else(alternate)
        .or(latest)
        .unwrap_or(primary);
    // 新建便签以主屏工作区为原点。已绑定的便签只能使用目标显示器自己的位置。
    let logical = if bounds.is_unassigned() {
        bounds.geometry()
    } else if display.persistable {
        bounds
            .monitor_bounds
            .get(&display.id)
            .copied()
            .or_else(|| (bounds.monitor.as_ref() == Some(&display.id)).then(|| bounds.geometry()))
            .unwrap_or_default()
    } else {
        NoteGeometry::default()
    };

    let width = (finite(logical.width, DEFAULT_WIDTH).max(MIN_WIDTH) * display.scale)
        .round()
        .min(f64::from(display.size.width)) as u32;
    let height = (finite(logical.height, DEFAULT_HEIGHT).max(MIN_HEIGHT) * display.scale)
        .round()
        .min(f64::from(display.size.height)) as u32;
    let x = f64::from(display.origin.x)
        + (finite(logical.x, DEFAULT_OFFSET) * display.scale)
            .clamp(0.0, f64::from(display.size.width - width));
    let y = f64::from(display.origin.y)
        + (finite(logical.y, DEFAULT_OFFSET) * display.scale)
            .clamp(0.0, f64::from(display.size.height - height));

    Some(ResolvedGeometry {
        display,
        geometry: PhysicalGeometry {
            position: PhysicalPosition::new(x.round() as i32, y.round() as i32),
            size: PhysicalSize::new(width, height),
        },
    })
}

#[derive(Clone)]
struct WindowPlacement {
    display_id: String,
    geometry: PhysicalGeometry,
}

const PLACEMENT_CORRECTIONS: u8 = 2;

enum PlacementStatus {
    Pending(Option<u8>),
    Settling {
        requested: WindowPlacement,
        verify_after: Instant,
        corrections: Option<u8>,
    },
    Ready(Option<WindowPlacement>),
}

struct Placement {
    desired: DesktopNoteBounds,
    topology_revision: u64,
    status: PlacementStatus,
}

impl Placement {
    fn request(
        &mut self,
        requested: WindowPlacement,
        corrections: Option<u8>,
        constrained: bool,
        apply: impl FnOnce(&PhysicalGeometry) -> tauri::Result<()>,
    ) -> tauri::Result<()> {
        // 留下待应用状态，哪怕只有位置或尺寸中的一项设置成功。
        self.status = PlacementStatus::Pending(corrections);
        apply(&requested.geometry)?;
        let corrections = if constrained {
            // 工作区放不下原生最小尺寸时，只确认实际位置，避免反复调整或覆盖已保存档案。
            Some(0)
        } else {
            corrections
        };
        self.status = PlacementStatus::Settling {
            requested,
            verify_after: Instant::now() + DISPLAY_SETTLE,
            corrections,
        };
        Ok(())
    }
}

#[derive(Default)]
struct DisplayTopology {
    displays: Vec<Display>,
    generation: u64,
    revision: u64,
    settle_until: Option<Instant>,
}

impl DisplayTopology {
    fn observe(&mut self, generation: u64, displays: Vec<Display>, now: Instant) {
        if self.generation != generation || self.displays != displays {
            self.generation = generation;
            self.displays = displays;
            self.revision += 1;
            self.settle_until = (!self.displays.is_empty()).then_some(now + DISPLAY_SETTLE);
        } else if self.settle_until.is_some_and(|deadline| now >= deadline) {
            self.settle_until = None;
        }
    }

    fn is_stable(&self) -> bool {
        !self.displays.is_empty() && self.settle_until.is_none()
    }
}

#[derive(Default)]
pub struct DesktopNoteWindows {
    placements: Mutex<HashMap<String, Placement>>,
    displays: Mutex<DisplayTopology>,
    persistence: Mutex<()>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotePatch {
    note_id: String,
    updates: Map<String, Value>,
    if_unchanged: Option<DesktopNoteRevision>,
    edit: Option<MarkdownEdit>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MarkdownEdit {
    content: String,
    title: String,
    owner_id: Option<String>,
    copy: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopNoteRevision {
    updated_at: Option<u64>,
}

// 与前端使用同一毫秒范围。删除标记缺失的记录留在原处，不参与编辑和同步。
fn note_revision(note: &Value) -> Option<u64> {
    const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
    let deleted = note.get("deletedAt")?;
    if !deleted.is_null() && !deleted.as_u64().is_some_and(|v| v <= MAX_SAFE_INTEGER) {
        return None;
    }
    note.get("updatedAt")
        .and_then(Value::as_u64)
        .filter(|v| *v <= MAX_SAFE_INTEGER)
}

// 仅把通过整批校验的快照交给 Store，失败时上层继续保留待写草稿。
fn apply_note_patches(
    mut notes: Vec<Value>,
    patches: Vec<DesktopNotePatch>,
) -> Result<(Vec<Value>, Vec<String>), &'static str> {
    const INVALID_NOTE: &str = "Desktop note revision or deletion state is invalid";
    let mut conflicts = Vec::new();
    for mut patch in patches {
        let current = notes
            .iter_mut()
            .filter(|note| note.get("id").and_then(Value::as_str) == Some(patch.note_id.as_str()))
            // 与前端列表一致，重复 ID 取最新版本，同版本取最后一条。
            .max_by_key(|note| note_revision(note));
        // 在持有写锁时核对编辑器看到的原文。仅移动、改色、同步回执不影响正文编辑。
        if let Some(edit) = patch.edit {
            let stored = current.as_deref();
            let content = patch
                .updates
                .get("content")
                .and_then(Value::as_str)
                .ok_or(INVALID_NOTE)?;
            if let Some(note) = stored {
                note_revision(note).ok_or(INVALID_NOTE)?;
                if let Some(owner) = note.pointer("/sync/ownerId").and_then(Value::as_str) {
                    if edit.owner_id.as_deref() != Some(owner) {
                        return Err("Desktop note owner changed");
                    }
                }
            }
            let matches = stored.is_some_and(|note| {
                let text = note
                    .get("content")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                note["deletedAt"].is_null()
                    && (note["kind"] == "todo")
                        == (edit.copy.get("kind").and_then(Value::as_str) == Some("todo"))
                    && (text == edit.content || text == content)
            });
            if !matches {
                let mut copy = Value::Object(edit.copy);
                let id = copy.get("id").and_then(Value::as_str).ok_or(INVALID_NOTE)?;
                if id.is_empty() || notes.iter().any(|note| note["id"] == id) {
                    return Err("Desktop note copy ID already exists");
                }
                note_revision(&copy).ok_or(INVALID_NOTE)?;
                copy["content"] = Value::String(content.to_owned());
                copy["visible"] = Value::Bool(false);
                notes.insert(0, copy);
                conflicts.push(patch.note_id);
                continue;
            }
            // 快速记可随首行更新自动标题，另一窗口另起的标题必须保留。
            if stored
                .and_then(|note| note.get("title"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                != edit.title
            {
                patch.updates.remove("title");
            }
        }
        let Some(current) = current else {
            if patch
                .if_unchanged
                .is_some_and(|revision| revision.updated_at.is_some())
            {
                continue;
            }
            let mut created = patch.updates;
            if created.contains_key("createdAt") {
                created.insert("id".into(), Value::String(patch.note_id));
                let created = Value::Object(created);
                note_revision(&created).ok_or(INVALID_NOTE)?;
                notes.insert(0, created);
            }
            continue;
        };
        let current_revision = note_revision(current).ok_or(INVALID_NOTE)?;
        let fields = current.as_object_mut().ok_or(INVALID_NOTE)?;
        if let Some(expected) = patch.if_unchanged {
            if expected.updated_at != Some(current_revision) {
                continue;
            }
            fields.extend(patch.updates);
        } else {
            if fields.get("deletedAt") != Some(&Value::Null) {
                continue;
            }
            for (key, value) in patch.updates {
                if key == "sync" {
                    if let Some(sync) = value.as_object() {
                        let current_sync = fields
                            .entry("sync")
                            .or_insert_with(|| Value::Object(Map::new()));
                        if let Some(current_sync) = current_sync.as_object_mut() {
                            // 编辑窗口未必已收到主窗口的上传回执。以落盘状态决定是否开始新一轮编辑。
                            let pending = current_sync.get("dirty") == Some(&Value::Bool(true));
                            for (field, value) in sync {
                                if field != "base" || !pending {
                                    current_sync.insert(field.clone(), value.clone());
                                }
                            }
                            continue;
                        }
                    }
                }
                if key == "updatedAt" {
                    let requested = value.as_u64().ok_or(INVALID_NOTE)?;
                    let revision = requested.max(current_revision + 1);
                    fields.insert(key, Value::from(revision));
                } else {
                    fields.insert(key, value);
                }
            }
        }
        note_revision(current).ok_or(INVALID_NOTE)?;
    }
    Ok((notes, conflicts))
}

#[tauri::command]
pub async fn persist_desktop_note_patches(
    app: AppHandle,
    state: State<'_, DesktopNoteWindows>,
    patches: Vec<DesktopNotePatch>,
) -> Result<Vec<String>, String> {
    let _transaction = state.persistence.lock().await;
    let store = app.store(STORE_PATH).map_err(|error| error.to_string())?;
    let original = store.get(NOTES_KEY);
    let notes = match &original {
        None => Vec::new(),
        Some(Value::Array(notes)) => notes.clone(),
        // 只有缺少键才是首次保存。列表损坏时拒绝整批补丁，供窗口保留草稿并重试。
        Some(_) => return Err("Desktop notes storage is invalid".into()),
    };
    let (notes, conflicts) = apply_note_patches(notes, patches)?;
    store.set(NOTES_KEY, Value::Array(notes));
    if let Err(error) = store.save() {
        // Store 先更新内存再落盘。失败后撤销这次内存改动，避免重试时把草稿当成已提交的新版本。
        if let Some(value) = original {
            store.set(NOTES_KEY, value);
        } else {
            store.delete(NOTES_KEY);
        }
        return Err(error.to_string());
    }
    Ok(conflicts)
}

fn window_label(note_id: &str) -> String {
    format!("{LABEL_PREFIX}{note_id}")
}

fn window_route(note_id: &str) -> String {
    format!("{ROUTE}?noteId={note_id}")
}

fn place_window(
    window: &WebviewWindow,
    placement: &mut Placement,
    displays: &[Display],
    corrections: Option<u8>,
) -> tauri::Result<()> {
    if let Some(resolved) = window_geometry(&placement.desired, displays) {
        let constrained = resolved.geometry.size.width
            < (MIN_WIDTH * resolved.display.scale).round() as u32
            || resolved.geometry.size.height < (MIN_HEIGHT * resolved.display.scale).round() as u32;
        let requested = WindowPlacement {
            display_id: resolved.display.id.clone(),
            geometry: resolved.geometry,
        };
        placement.request(requested, corrections, constrained, |geometry| {
            window.set_position(geometry.position)?;
            window.set_size(geometry.size)
        })?;
        // 等待原生窗口处理 DPI 和移动消息，避免把自动布局写成用户的位置。
        let window = window.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(DISPLAY_SETTLE).await;
            let _ = window.emit_to(window.label(), CAPTURE_EVENT, ());
        });
    }
    Ok(())
}

fn topology_generation() -> u64 {
    #[cfg(target_os = "windows")]
    {
        windows_displays::topology_generation()
    }
    #[cfg(not(target_os = "windows"))]
    {
        0
    }
}

fn current_window_geometry<'a>(
    window: &WebviewWindow,
    displays: &'a [Display],
) -> tauri::Result<Option<(&'a Display, PhysicalGeometry)>> {
    let Some(monitor) = window.current_monitor()? else {
        return Ok(None);
    };
    let Some(display) = displays
        .iter()
        .find(|display| display.matches_monitor(&monitor))
    else {
        return Ok(None);
    };
    let position = window.outer_position()?;
    let size = window.inner_size()?;
    let center_x = f64::from(position.x) + f64::from(size.width) / 2.0;
    let center_y = f64::from(position.y) + f64::from(size.height) / 2.0;
    Ok(
        (size.width > 0 && size.height > 0 && display.contains_point(center_x, center_y))
            .then_some((display, PhysicalGeometry { position, size })),
    )
}

fn restore_window(
    window: &WebviewWindow,
    placement: &mut Placement,
    topology: &DisplayTopology,
) -> tauri::Result<()> {
    if placement.topology_revision != topology.revision {
        placement.topology_revision = topology.revision;
        placement.status = PlacementStatus::Pending(Some(PLACEMENT_CORRECTIONS));
    }
    match &placement.status {
        PlacementStatus::Pending(corrections) => {
            place_window(window, placement, &topology.displays, *corrections)?;
        }
        PlacementStatus::Settling {
            requested,
            verify_after,
            corrections,
        } if Instant::now() >= *verify_after => {
            let observed =
                current_window_geometry(window, &topology.displays)?.map(|(display, geometry)| {
                    WindowPlacement {
                        display_id: display.id.clone(),
                        geometry,
                    }
                });
            let matches = observed.as_ref().is_some_and(|actual| {
                actual.display_id == requested.display_id
                    && actual.geometry.matches_request(&requested.geometry)
            });
            let baseline = if matches {
                observed
            } else {
                match *corrections {
                    Some(remaining) if remaining > 0 => {
                        return place_window(
                            window,
                            placement,
                            &topology.displays,
                            Some(remaining - 1),
                        );
                    }
                    // 校正耗尽后，用实际位置过滤系统调整，后续真实移动仍能保存。
                    Some(_) => observed,
                    // 普通打开便签后，应保留用户在稳定化期间主动移动的位置。
                    None => Some(requested.clone()),
                }
            };
            if let Some(baseline) = baseline {
                // 第一次定位成功后采集实际工作区位置。后续自动恢复不能覆盖各屏幕的用户设置。
                let initial =
                    matches && placement.desired.is_unassigned() && *corrections != Some(0);
                placement.status = PlacementStatus::Ready((!initial).then_some(baseline));
                let _ = window.emit_to(window.label(), CAPTURE_EVENT, ());
            }
        }
        _ => (),
    }
    Ok(())
}

fn apply_display_changes(
    app: &AppHandle,
    placements: &mut HashMap<String, Placement>,
    topology: &mut DisplayTopology,
) {
    let generation = topology_generation();
    let displays = available_displays(app);
    let observed_generation = topology_generation();
    let displays = match displays {
        Ok(displays) if generation == observed_generation => displays,
        Ok(_) => Vec::new(),
        Err(error) => {
            log::debug!("Unable to inspect display topology for sticky notes: {error}");
            Vec::new()
        }
    };
    topology.observe(observed_generation, displays, Instant::now());
    if !topology.is_stable() {
        return;
    }
    placements.retain(|label, placement| {
        if placement.topology_revision == topology.revision
            && matches!(placement.status, PlacementStatus::Ready(_))
        {
            return true;
        }
        let Some(window) = app.get_webview_window(label) else {
            return false;
        };
        if let Err(error) = restore_window(&window, placement, topology) {
            log::warn!("Failed to restore note position for {label}: {error}");
        }
        true
    });
}

pub fn watch_displays(app: AppHandle) {
    #[cfg(target_os = "windows")]
    if let Some(main) = app.get_webview_window("main") {
        windows_displays::watch_session(&main);
    }

    tauri::async_runtime::spawn(async move {
        let state = app.state::<DesktopNoteWindows>();
        let mut delay = std::time::Duration::ZERO;
        loop {
            tokio::time::sleep(delay).await;
            delay = DISPLAY_CHECK_INTERVAL;
            let mut placements = state.placements.lock().await;
            if placements.is_empty() {
                continue;
            }
            let mut displays = state.displays.lock().await;
            apply_display_changes(&app, &mut placements, &mut displays);
            if let Some(deadline) = displays.settle_until {
                delay = deadline.saturating_duration_since(Instant::now());
            }
        }
    });
}

#[tauri::command]
pub async fn ensure_desktop_note_window(
    app: AppHandle,
    state: State<'_, DesktopNoteWindows>,
    payload: EnsureDesktopNoteWindowPayload,
) -> Result<(), String> {
    let shutdown = app.state::<crate::shutdown::ExitCoordinator>();
    let _editor_creation = shutdown.begin_editor_open().await?;
    let label = window_label(&payload.note_id);
    let mut placements = state.placements.lock().await;
    let mut displays = state.displays.lock().await;
    apply_display_changes(&app, &mut placements, &mut displays);

    let window = if let Some(window) = app.get_webview_window(&label) {
        window
    } else {
        let builder = WebviewWindowBuilder::new(
            &app,
            &label,
            WebviewUrl::App(window_route(&payload.note_id).into()),
        )
        .title(WINDOW_TITLE)
        .transparent(true)
        .inner_size(DEFAULT_WIDTH, DEFAULT_HEIGHT)
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        .decorations(false)
        .resizable(true)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .visible(false)
        .focused(false);

        // Let WebView2 deliver HTML drag and drop events to the Todo editor.
        #[cfg(target_os = "windows")]
        let builder = builder.disable_drag_drop_handler();

        #[cfg(target_os = "macos")]
        let builder = builder.visible_on_all_workspaces(true);

        let window = builder.build().map_err(|error| error.to_string())?;
        let mut placement = Placement {
            desired: payload.bounds,
            topology_revision: displays.revision,
            status: PlacementStatus::Pending(None),
        };
        if let Err(error) = place_window(&window, &mut placement, &displays.displays, None) {
            log::warn!("Failed to position new note {label}: {error}");
        }
        placements.insert(label, placement);

        let event_window = window.clone();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                #[cfg(target_os = "windows")]
                windows_desktop::forget(event_window.label());
                let app = event_window.app_handle().clone();
                let label = event_window.label().to_string();
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<DesktopNoteWindows>();
                    let mut placements = state.placements.lock().await;
                    if app.get_webview_window(&label).is_none() {
                        placements.remove(&label);
                    }
                });
            }
            if matches!(
                event,
                WindowEvent::Moved(_)
                    | WindowEvent::Resized(_)
                    | WindowEvent::ScaleFactorChanged { .. }
            ) {
                let _ = event_window.emit_to(event_window.label(), CAPTURE_EVENT, ());
            }
        });
        window
    };
    if payload.activate {
        #[cfg(target_os = "windows")]
        activate_on_current_desktop(&window).await;
        window.unminimize().map_err(|error| error.to_string())?;
    }
    window.show().map_err(|error| error.to_string())?;
    #[cfg(target_os = "windows")]
    windows_desktop::track(&window);
    if payload.activate {
        window.set_focus().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
async fn activate_on_current_desktop(window: &WebviewWindow) {
    use windows::Win32::{
        Foundation::HWND,
        System::Com::{CoCreateInstance, CLSCTX_ALL},
        UI::{
            Shell::{IVirtualDesktopManager, VirtualDesktopManager},
            WindowsAndMessaging::GetForegroundWindow,
        },
    };

    let (complete, completed) = tokio::sync::oneshot::channel();
    let target = window.clone();
    if let Err(error) = window.run_on_main_thread(move || {
        let result = (|| -> anyhow::Result<()> {
            let hwnd = HWND(target.hwnd()?.0);
            // SAFETY: Tauri's main thread hosts WebView2 and is initialized for COM.
            // Both window handles are obtained from Win32/Tauri just before the COM calls.
            unsafe {
                let desktops: IVirtualDesktopManager =
                    CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_ALL)?;
                if desktops.IsWindowOnCurrentVirtualDesktop(hwnd)?.as_bool() {
                    return Ok(());
                }
                let foreground = GetForegroundWindow();
                if !foreground.is_invalid()
                    && desktops
                        .IsWindowOnCurrentVirtualDesktop(foreground)?
                        .as_bool()
                {
                    let desktop = desktops.GetWindowDesktopId(foreground)?;
                    desktops.MoveWindowToDesktop(hwnd, &desktop)?;
                }
            }
            Ok(())
        })();
        if let Err(error) = result {
            log::warn!("Failed to move sticky note to the current virtual desktop: {error}");
        }
        let _ = complete.send(());
    }) {
        log::warn!("Failed to schedule sticky note activation: {error}");
        return;
    }
    let _ = completed.await;
}

#[tauri::command]
pub async fn capture_desktop_note_bounds(
    window: WebviewWindow,
    state: State<'_, DesktopNoteWindows>,
) -> Result<Option<DesktopNoteBounds>, String> {
    let mut placements = state.placements.lock().await;
    let mut displays = state.displays.lock().await;
    apply_display_changes(window.app_handle(), &mut placements, &mut displays);
    if !displays.is_stable() {
        return Ok(None);
    }
    let Some(placement) = placements.get_mut(window.label()) else {
        return Ok(None);
    };

    (|| -> tauri::Result<Option<DesktopNoteBounds>> {
        let PlacementStatus::Ready(requested) = &placement.status else {
            return Ok(None);
        };
        if !window.is_visible()? || window.is_minimized()? {
            return Ok(None);
        }
        let Some((display, geometry)) = current_window_geometry(&window, &displays.displays)?
        else {
            return Ok(None);
        };
        if !display.persistable || topology_generation() != displays.generation {
            return Ok(None);
        }
        if requested
            .as_ref()
            .is_some_and(|request| request.display_id == display.id && request.geometry == geometry)
        {
            return Ok(None);
        }
        let (x, y) = display.logical_offset(geometry.position);
        let logical = NoteGeometry {
            x,
            y,
            width: (f64::from(geometry.size.width) / display.scale).max(MIN_WIDTH),
            height: (f64::from(geometry.size.height) / display.scale).max(MIN_HEIGHT),
        };
        placement
            .desired
            .record(display, logical, &displays.displays);
        placement.status = PlacementStatus::Ready(None);
        Ok(Some(placement.desired.clone()))
    })()
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn suspend_desktop_note_windows(
    app: AppHandle,
    state: State<'_, DesktopNoteWindows>,
) -> Result<(), String> {
    let placements = state.placements.lock().await;
    let mut first_error = None;
    for label in placements.keys() {
        if let Some(window) = app.get_webview_window(label) {
            if let Err(error) = window.hide() {
                log::warn!("Failed to suspend desktop note {label}: {error}");
                first_error.get_or_insert_with(|| error.to_string());
            } else {
                #[cfg(target_os = "windows")]
                windows_desktop::refresh_after_hide(&window);
            }
        }
    }
    first_error.map_or(Ok(()), Err)
}

#[tauri::command]
pub async fn close_desktop_note_window(
    app: AppHandle,
    payload: DesktopNoteIdPayload,
) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(&window_label(&payload.note_id)) {
        // 远端关闭也让编辑窗口先落盘。删除标记写入后，原生层将拒绝该窗口的任何后续补丁。
        window.close().map_err(|error| error.to_string())?;
        if payload.wait_for_close {
            tokio::time::timeout(std::time::Duration::from_secs(8), async {
                while app.get_webview_window(window.label()).is_some() {
                    tokio::time::sleep(std::time::Duration::from_millis(40)).await;
                }
            })
            .await
            .map_err(|_| "Timed out waiting for the note editor to save".to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn display(id: &str, x: i32, scale: f64, primary: bool) -> Display {
        Display {
            id: id.to_string(),
            name: Some(id.to_string()),
            persistable: true,
            remote: id.starts_with(REMOTE_DISPLAY_PREFIX),
            position: PhysicalPosition::new(x, 0),
            origin: PhysicalPosition::new(x, 40),
            size: PhysicalSize::new(1920, 1040),
            scale,
            primary,
        }
    }

    fn bounds(monitor: Option<&str>, x: f64, y: f64) -> DesktopNoteBounds {
        DesktopNoteBounds {
            x,
            y,
            width: 320.0,
            height: 280.0,
            monitor: monitor.map(str::to_string),
            preferred_monitor: None,
            monitor_bounds: HashMap::new(),
        }
    }

    #[test]
    fn empty_snapshot_invalidates_capture_and_same_displays_must_settle_again() {
        let main = display("windows:main", 0, 1.0, true);
        let mut topology = DisplayTopology::default();
        let started = Instant::now();
        topology.observe(0, vec![main.clone()], started);
        assert!(!topology.is_stable());
        let stable = started + DISPLAY_SETTLE;
        topology.observe(0, vec![main.clone()], stable);
        assert!(topology.is_stable());

        topology.observe(0, Vec::new(), stable);
        assert!(!topology.is_stable());
        assert!(topology.displays.is_empty());
        let recovery = stable + DISPLAY_CHECK_INTERVAL;
        topology.observe(0, vec![main.clone()], recovery);
        assert!(!topology.is_stable());
        topology.observe(0, vec![main], recovery + DISPLAY_SETTLE);
        assert!(topology.is_stable());
    }

    #[test]
    fn reconnect_generation_restarts_settling_even_when_displays_match() {
        let main = display("windows:main", 0, 1.0, true);
        let mut topology = DisplayTopology::default();
        let started = Instant::now();
        topology.observe(1, vec![main.clone()], started);
        let revision = topology.revision;
        let reconnect = started + DISPLAY_SETTLE;
        topology.observe(2, vec![main.clone()], reconnect);
        assert_ne!(topology.revision, revision);
        assert!(!topology.is_stable());
        topology.observe(2, vec![main.clone()], reconnect + DISPLAY_SETTLE / 2);
        assert!(!topology.is_stable());
        topology.observe(2, vec![main], reconnect + DISPLAY_SETTLE);
        assert!(topology.is_stable());
    }

    #[test]
    fn failed_placement_stays_pending_on_the_same_topology() {
        let requested = WindowPlacement {
            display_id: "windows:main".into(),
            geometry: PhysicalGeometry {
                position: PhysicalPosition::new(120, 160),
                size: PhysicalSize::new(320, 280),
            },
        };
        let mut placement = Placement {
            desired: bounds(None, 120.0, 120.0),
            topology_revision: 1,
            status: PlacementStatus::Ready(None),
        };
        let corrections = Some(PLACEMENT_CORRECTIONS);
        assert!(placement
            .request(requested.clone(), corrections, false, |_| {
                Err(tauri::Error::WindowNotFound)
            })
            .is_err());
        assert!(matches!(
            placement.status,
            PlacementStatus::Pending(Some(PLACEMENT_CORRECTIONS))
        ));
        let before_retry = Instant::now();
        placement
            .request(requested.clone(), corrections, false, |geometry| {
                assert_eq!(geometry, &requested.geometry);
                Ok(())
            })
            .unwrap();
        assert_eq!(placement.topology_revision, 1);
        assert!(matches!(
            placement.status,
            PlacementStatus::Settling { verify_after, .. }
                if verify_after >= before_retry + DISPLAY_SETTLE
        ));
        placement
            .request(requested, corrections, true, |_| Ok(()))
            .unwrap();
        assert!(matches!(
            placement.status,
            PlacementStatus::Settling {
                corrections: Some(0),
                ..
            }
        ));
    }

    #[test]
    fn formats_window_label_and_route() {
        assert_eq!(window_label("abc-123"), "desktop-note-abc-123");
        assert_eq!(
            window_route("abc-123"),
            "index.html#/sticky-note?noteId=abc-123"
        );
    }

    #[test]
    fn resolves_relative_position_at_target_dpi() {
        let displays = [
            display("primary", 0, 1.0, true),
            display("left", -1920, 1.5, false),
        ];
        let PhysicalGeometry { position, size } =
            window_geometry(&bounds(Some("left"), 120.0, 120.0), &displays)
                .unwrap()
                .geometry;
        assert_eq!(position, PhysicalPosition::new(-1740, 220));
        assert_eq!(size, PhysicalSize::new(480, 420));
    }

    #[test]
    fn restores_note_to_same_display_after_rearrangement() {
        let displays = [
            display("primary", 0, 1.0, true),
            display("left", 1920, 1.25, false),
        ];
        let PhysicalGeometry { position, size } =
            window_geometry(&bounds(Some("left"), 120.0, 120.0), &displays)
                .unwrap()
                .geometry;
        assert_eq!(position, PhysicalPosition::new(2070, 190));
        assert_eq!(size, PhysicalSize::new(400, 350));
    }

    #[test]
    fn uses_default_position_when_saved_display_is_disconnected() {
        let displays = [display("primary", 0, 1.0, true)];
        let PhysicalGeometry { position, size } =
            window_geometry(&bounds(Some("missing"), 2700.0, 900.0), &displays)
                .unwrap()
                .geometry;
        assert_eq!(position, PhysicalPosition::new(120, 160));
        assert_eq!(size, PhysicalSize::new(320, 280));
    }

    #[test]
    fn new_notes_use_primary_work_area_offsets_and_cannot_land_on_a_negative_origin_display() {
        let displays = [
            display("windows:main", 0, 1.0, true),
            display("windows:left", -1920, 1.5, false),
        ];
        let initial = window_geometry(&bounds(None, 120.0, 240.0), &displays).unwrap();
        assert_eq!(initial.geometry.position, PhysicalPosition::new(120, 280));
        let clamped = window_geometry(&bounds(None, -600.0, 240.0), &displays).unwrap();
        assert_eq!(clamped.display.id, "windows:main");
        assert_eq!(clamped.geometry.position, PhysicalPosition::new(0, 280));
    }

    #[test]
    fn clamps_selected_monitor_geometry_to_the_work_area() {
        let displays = [display("windows:main", 0, 1.0, true)];
        let note = bounds(Some("windows:main"), 2700.0, 900.0);
        let resolved = window_geometry(&note, &displays).unwrap();
        assert_eq!(resolved.geometry.position, PhysicalPosition::new(1600, 800));
    }

    #[test]
    fn restores_independent_display_profiles_after_fallback_edit_and_restart() {
        let main = display("windows:main", 0, 1.0, true);
        let projector = display("windows:projector-a", 1920, 1.25, false);
        let main_geometry = NoteGeometry {
            x: 237.0,
            y: 146.0,
            ..Default::default()
        };
        let projector_geometry = NoteGeometry {
            x: 133.6,
            y: 98.4,
            width: 320.8,
            height: 281.6,
        };
        let mut note = bounds(None, 120.0, 120.0);
        note.record(&main, main_geometry, std::slice::from_ref(&main));
        let extended = [main.clone(), projector.clone()];
        note.record(&projector, projector_geometry, &extended);
        let fallback = window_geometry(&note, std::slice::from_ref(&main)).unwrap();
        assert_eq!(fallback.geometry.position, PhysicalPosition::new(237, 186));

        let updated_main = NoteGeometry {
            x: 315.0,
            ..main_geometry
        };
        note.record(&main, updated_main, std::slice::from_ref(&main));
        let saved = serde_json::to_value(&note).unwrap();
        assert_eq!(saved["monitor"], main.id);
        assert_eq!(saved["preferredMonitor"], projector.id);
        assert_eq!(saved["monitorBounds"][&projector.id]["x"], 133.6);
        let reopened: DesktopNoteBounds = serde_json::from_value(saved).unwrap();
        assert_eq!(reopened.monitor_bounds[&main.id], updated_main);
        let rearranged = [main, display(&projector.id, -1920, 1.25, false)];
        let restored = window_geometry(&reopened, &rearranged).unwrap();
        assert_eq!(restored.display.id, projector.id);
        assert_eq!(
            restored.geometry.position,
            PhysicalPosition::new(-1753, 163)
        );
        assert_eq!(restored.geometry.size, PhysicalSize::new(401, 352));
    }

    #[test]
    fn reused_display_alias_does_not_inherit_a_different_projectors_geometry() {
        let mut original = display("windows:projector-a", 0, 1.0, true);
        let mut replacement = display("windows:projector-b", 0, 1.0, true);
        let alias = r"\\.\DISPLAY2";
        original.name = Some(alias.into());
        replacement.name = Some(alias.into());
        let original_geometry = NoteGeometry {
            x: 630.0,
            y: 456.0,
            ..Default::default()
        };
        let mut note = bounds(None, 120.0, 120.0);
        note.record(
            &original,
            original_geometry,
            std::slice::from_ref(&original),
        );
        let fallback = window_geometry(&note, std::slice::from_ref(&replacement)).unwrap();
        assert_eq!(fallback.display.id, replacement.id);
        assert_eq!(fallback.geometry.position, PhysicalPosition::new(120, 160));
        let replacement_geometry = NoteGeometry {
            x: 147.0,
            y: 178.0,
            ..Default::default()
        };
        note.record(
            &replacement,
            replacement_geometry,
            std::slice::from_ref(&replacement),
        );
        assert_eq!(note.monitor_bounds[&original.id], original_geometry);
        assert_eq!(note.monitor_bounds[&replacement.id], replacement_geometry);
        assert_eq!(
            note.preferred_monitor.as_deref(),
            Some(original.id.as_str())
        );
    }

    #[test]
    fn preserves_the_last_known_monitor_when_first_recording_a_remote_position() {
        let remote = display("windows:rdp:display1", 0, 1.0, true);
        let mut note = bounds(Some("windows:panel"), 580.0, 340.0);
        note.record(
            &remote,
            NoteGeometry::default(),
            std::slice::from_ref(&remote),
        );
        assert_eq!(note.monitor_bounds["windows:panel"].x, 580.0);
        assert_eq!(note.preferred_monitor(), Some("windows:panel"));
    }

    #[test]
    fn remembers_remote_and_physical_positions_independently() {
        let physical = display("windows:panel", 0, 1.0, true);
        let remote = display("windows:rdp:display1", 0, 1.5, true);
        let local_displays = std::slice::from_ref(&physical);
        let remote_displays = std::slice::from_ref(&remote);
        let local_geometry = NoteGeometry {
            x: 540.0,
            y: 220.0,
            ..Default::default()
        };
        let remote_geometry = NoteGeometry {
            x: 295.0,
            y: 178.0,
            ..Default::default()
        };
        let mut note = bounds(None, 120.0, 120.0);
        note.record(&physical, local_geometry, local_displays);
        let fallback = window_geometry(&note, remote_displays).unwrap();
        assert_eq!(fallback.geometry.position, PhysicalPosition::new(180, 220));

        note.record(&remote, remote_geometry, remote_displays);
        assert_eq!(note.preferred_monitor(), Some(physical.id.as_str()));
        assert_eq!(note.monitor_bounds[&physical.id], local_geometry);
        let saved = serde_json::to_value(note).unwrap();
        let reopened: DesktopNoteBounds = serde_json::from_value(saved).unwrap();
        let restored = window_geometry(&reopened, local_displays).unwrap();
        assert_eq!(restored.geometry.position, PhysicalPosition::new(540, 260));
        let restored = window_geometry(&reopened, remote_displays).unwrap();
        assert_eq!(restored.geometry.position, PhysicalPosition::new(443, 307));
    }

    #[test]
    fn remote_display_cannot_adopt_a_local_monitor_alias() {
        let alias = "DISPLAY1";
        let mut remote = display("windows:rdp:display1", 0, 1.0, true);
        remote.name = Some(alias.into());
        let mut physical = display("windows:panel", 0, 1.0, true);
        physical.name = Some(alias.into());
        let remote_displays = std::slice::from_ref(&remote);
        let mut note = bounds(Some(alias), 580.0, 340.0);
        let fallback = window_geometry(&note, remote_displays).unwrap();
        assert_eq!(fallback.geometry.position, PhysicalPosition::new(120, 160));

        note.record(&remote, NoteGeometry::default(), remote_displays);
        assert_eq!(note.monitor_bounds[&remote.id], NoteGeometry::default());
        assert!(!note.monitor_bounds.contains_key(&physical.id));
        let local = window_geometry(&note, std::slice::from_ref(&physical)).unwrap();
        assert_eq!(local.geometry.position, PhysicalPosition::new(120, 160));
    }

    #[test]
    fn duplicate_display_identities_are_not_persistable() {
        let mut displays = [
            display("windows:ambiguous", 0, 1.0, true),
            display("windows:ambiguous", -1920, 1.5, false),
            display("windows:unique", 1920, 1.0, false),
        ];
        disambiguate_windows_displays(&mut displays);
        assert!(!displays[0].persistable);
        assert!(!displays[1].persistable);
        assert_ne!(displays[0].id, displays[1].id);
        assert_eq!(displays[2].id, "windows:unique");
        assert!(displays[2].persistable);
    }

    #[test]
    fn unidentified_display_cannot_claim_a_saved_alias() {
        let alias = r"\\.\DISPLAY2";
        let main = display("windows:main", 0, 1.0, true);
        let mut unverified = display("unidentified:1920,0", 1920, 1.0, false);
        unverified.name = Some(alias.into());
        unverified.persistable = false;
        let displays = [main.clone(), unverified];
        let note = bounds(Some(alias), 455.0, 238.0);
        let resolved = window_geometry(&note, &displays).unwrap();
        assert_eq!(resolved.display.id, main.id);
    }

    #[test]
    fn restores_known_alternate_projector_when_preferred_is_still_absent() {
        let main = display("windows:main", 0, 1.0, true);
        let original = display("windows:projector-a", 1920, 1.0, false);
        let replacement = display("windows:projector-b", 1920, 1.0, false);
        let default_geometry = NoteGeometry::default();
        let replacement_geometry = NoteGeometry {
            x: 218.0,
            ..default_geometry
        };
        let mut note = bounds(None, 120.0, 120.0);
        note.record(&original, default_geometry, std::slice::from_ref(&original));
        let alternate = [main.clone(), replacement.clone()];
        let unknown = window_geometry(&note, &alternate).unwrap();
        assert_eq!(unknown.display.id, main.id);
        note.record(&replacement, replacement_geometry, &alternate);
        note.record(&main, default_geometry, std::slice::from_ref(&main));
        let reopened = serde_json::from_str(&serde_json::to_string(&note).unwrap()).unwrap();
        let restored = window_geometry(&reopened, &alternate).unwrap();
        assert_eq!(restored.display.id, replacement.id);
        assert_eq!(restored.geometry.position, PhysicalPosition::new(2138, 160));

        let original_returned = [main.clone(), original, replacement];
        note.record(&main, default_geometry, &original_returned);
        assert_eq!(
            window_geometry(&note, &original_returned)
                .unwrap()
                .display
                .id,
            main.id
        );
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn temporary_display_names_cannot_override_a_saved_device_profile() {
        let main = display("windows:main", 0, 1.0, true);
        let mut projector = display("windows:projector", 1920, 1.0, false);
        let alias = r"\\.\DISPLAY2";
        projector.name = Some(alias.into());
        let mut note = bounds(Some(alias), 455.0, 238.0);
        let displays = [main.clone(), projector.clone()];
        let initial = window_geometry(&note, &displays).unwrap();
        assert_eq!(initial.display.id, main.id);
        assert_eq!(initial.geometry.position, PhysicalPosition::new(120, 160));

        note.record(&main, NoteGeometry::default(), &displays);
        assert!(!note.monitor_bounds.contains_key(alias));
        assert!(!note.monitor_bounds.contains_key(&projector.id));
        assert_eq!(note.preferred_monitor(), Some(main.id.as_str()));
    }

    #[test]
    fn concurrent_markdown_edit_keeps_original_or_deletion_and_saves_hidden_draft() {
        for original in [
            Some(json!({"id":"n", "content":"other", "updatedAt":2, "deletedAt":null})),
            Some(json!({"id":"n", "content":"before", "updatedAt":2, "deletedAt":2})),
            None,
        ] {
            let before: Vec<_> = original.into_iter().collect();
            let patches = serde_json::from_value(json!([{
                "noteId":"n", "updates":{"content":"local", "updatedAt":3},
                "edit":{"content":"before", "title":"", "copy":{
                    "id":"copy", "title":"conflict", "visible":false, "updatedAt":3, "deletedAt":null,
                    "sync":{"dirty":true, "ownerId":"account"}
                }}
            }])).unwrap();
            let (after, conflicts) = apply_note_patches(before.clone(), patches).unwrap();
            assert_eq!(conflicts, vec!["n"]);
            assert_eq!(after[1..], before);
            assert_eq!(after[0]["content"], "local");
            assert_eq!(after[0]["visible"], false);
            assert_eq!(after[0]["sync"]["ownerId"], "account");
            assert_eq!(after[0]["sync"]["dirty"], true);
        }
    }

    #[test]
    fn markdown_edit_respects_owner_and_preserves_concurrent_metadata() {
        let notes = vec![
            json!({"id":"n", "title":"custom", "content":"before", "visible":true,
            "updatedAt":5, "deletedAt":null, "sync":{"ownerId":"alice"}}),
        ];
        let edit = |owner: &str| {
            serde_json::from_value(json!([{
                "noteId":"n", "updates":{"title":"auto", "content":"changed", "updatedAt":4},
                "edit":{"content":"before", "title":"before", "ownerId":owner, "copy":{}}
            }]))
            .unwrap()
        };
        assert!(apply_note_patches(notes.clone(), edit("bob")).is_err());
        let (after, conflicts) = apply_note_patches(notes, edit("alice")).unwrap();
        assert!(conflicts.is_empty());
        assert_eq!(after[0]["title"], "custom");
        assert_eq!(after[0]["content"], "changed");
        assert_eq!(after[0]["visible"], true);
        assert_eq!(after[0]["updatedAt"], 6);
    }

    #[test]
    fn patches_target_the_same_latest_duplicate_as_the_note_list() {
        let notes = vec![
            json!({"id":"a","content":"old","updatedAt":1,"deletedAt":null}),
            json!({"id":"a","content":"new","updatedAt":2,"deletedAt":null}),
        ];
        let patches = serde_json::from_value(json!([
            {"noteId":"a","updates":{"updatedAt":3,"content":"edited"}}
        ]))
        .unwrap();
        let (notes, _) = apply_note_patches(notes, patches).unwrap();
        assert_eq!(notes[0]["content"], "old");
        assert_eq!(notes[1]["content"], "edited");
    }

    #[test]
    fn unsupported_records_do_not_shadow_active_notes_or_accept_late_edits() {
        let notes = vec![
            json!({"id":"a","content":"active","updatedAt":1,"deletedAt":null}),
            json!({"id":"a","content":"unsupported","updatedAt":3}),
            json!({"id":"b","content":"invalid","updatedAt":2,"deletedAt":false}),
        ];
        let patches = serde_json::from_value(json!([
            {"noteId":"a","updates":{"updatedAt":2,"content":"edited"}}
        ]))
        .unwrap();
        let (notes, _) = apply_note_patches(notes, patches).unwrap();
        assert_eq!(notes[0]["content"], "edited");
        assert_eq!(notes[1]["content"], "unsupported");
        assert_eq!(notes[2]["content"], "invalid");
        let late = serde_json::from_value(json!([
            {"noteId":"b","updates":{"updatedAt":3,"content":"late"}}
        ]))
        .unwrap();
        assert!(apply_note_patches(notes, late).is_err());
    }

    #[test]
    fn refuses_an_invalid_revision_instead_of_saving_an_unreadable_note() {
        let notes = vec![json!({"id":"a","updatedAt":9007199254740991_u64,"deletedAt":null})];
        let patches = serde_json::from_value(json!([
            {"noteId":"a","updates":{"updatedAt":1,"content":"edited"}}
        ]))
        .unwrap();
        assert!(apply_note_patches(notes, patches).is_err());
    }

    #[test]
    fn patch_preserves_other_notes_and_concurrent_fields() {
        let notes = vec![
            json!({"id":"a","content":"before","visible":true,"updatedAt":7,"deletedAt":null,"sync":{"dirty":false}}),
            json!({"id":"b","content":"untouched","updatedAt":5}),
        ];
        let patches = serde_json::from_value(json!([
            {"noteId":"a","updates":{"content":"- [x] done","updatedAt":8,"sync":{"dirty":true}}},
            {"noteId":"a","updates":{"visible":false,"updatedAt":8}},
            {"noteId":"c","updates":{"content":"new note","createdAt":9,"updatedAt":9,"deletedAt":null}}
        ]))
        .unwrap();
        let (notes, _) = apply_note_patches(notes, patches).unwrap();
        assert_eq!(notes[0]["id"], "c");
        assert_eq!(
            notes[1],
            json!({
                "id":"a","content":"- [x] done","visible":false,"updatedAt":9,"deletedAt":null,"sync":{"dirty":true}
            })
        );
        assert_eq!(notes[2]["content"], "untouched");
    }

    #[test]
    fn editor_uses_first_base_after_acknowledgement_only() {
        let notes = vec![json!({"id":"a","updatedAt":1,"deletedAt":null,"sync":{"dirty":false}})];
        let patches = serde_json::from_value(json!([
            {"noteId":"a","updates":{"content":"first","updatedAt":2,"sync":{"dirty":true,"base":{"content":""}}}},
            {"noteId":"a","updates":{"content":"second","updatedAt":3,"sync":{"dirty":true,"base":{"content":"first"}}}}
        ])).unwrap();
        let (notes, _) = apply_note_patches(notes, patches).unwrap();
        assert_eq!(notes[0]["content"], "second");
        assert_eq!(notes[0]["sync"]["base"]["content"], "");
    }

    #[test]
    fn late_sync_and_editor_writes_preserve_newer_changes_and_tombstones() {
        let notes = vec![json!({"id":"a","content":"newer","updatedAt":7,"deletedAt":null})];
        let patches = serde_json::from_value(json!([
            {"noteId":"a","updates":{"content":"older","updatedAt":6},"ifUnchanged":{"updatedAt":5}},
            {"noteId":"a","updates":{"deletedAt":8,"visible":false,"updatedAt":8}},
            {"noteId":"a","updates":{"content":"late","updatedAt":9}}
        ])).unwrap();
        let (notes, _) = apply_note_patches(notes, patches).unwrap();
        assert_eq!(notes[0]["content"], "newer");
        assert_eq!(notes[0]["deletedAt"], 8);
        assert_eq!(notes[0]["visible"], false);
    }
}
