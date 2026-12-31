//! 单目录 Markdown 知识库。索引仅存在本机 Store 中，目录可直接交给外部编辑器。
use super::{note_revision, DesktopNoteWindows, NOTES_KEY, STORE_PATH};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State, Webview};
use tauri_plugin_store::StoreExt;
use uuid::Uuid;

const INDEX: &str = "knowledge_index";
const LIMIT: usize = 1_000_000;
const INVALID: &str = "invalid";
const IO: &str = "io";

#[derive(Default, Serialize, Deserialize, PartialEq)]
struct Library {
    root: String,
    owner: Option<String>,
    entries: BTreeMap<String, Entry>,
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Entry {
    file: String,
    base: String,
    title: String,
    stamp: String,
    revision: u64,
}

#[derive(Serialize, Default)]
pub(crate) struct Report {
    root: String,
    changed: bool,
    files: BTreeMap<String, String>,
    missing: Vec<String>,
    conflicts: Vec<String>,
    skipped: usize,
    blocked: bool,
}

fn hash(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

fn stamp(meta: &fs::Metadata) -> io::Result<String> {
    Ok(format!(
        "{}:{}",
        meta.len(),
        meta.modified()?
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ))
}

fn scan(
    root: &Path,
    dir: &Path,
    files: &mut BTreeMap<String, String>,
    depth: u8,
) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let item = entry?;
        let name = item.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let meta = item.metadata()?;
        if linked(&meta) {
            continue;
        }
        let path = item.path();
        if meta.is_dir() && depth < 32 {
            scan(root, &path, files, depth + 1)?
        } else if meta.is_file()
            && path
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("md"))
        {
            let relative = path
                .strip_prefix(root)
                .map_err(|_| io::ErrorKind::InvalidData)?;
            files.insert(relative.to_string_lossy().into_owned(), stamp(&meta)?);
        }
    }
    Ok(())
}

fn read(path: &Path) -> io::Result<String> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || linked(&meta) || meta.len() > 4 * LIMIT as u64 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut text = String::new();
    fs::File::open(path)?
        .take(4 * LIMIT as u64 + 1)
        .read_to_string(&mut text)?;
    if text.starts_with('\u{feff}') {
        text.remove(0);
    }
    if text.encode_utf16().take(LIMIT + 1).count() > LIMIT || text.contains('\0') {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(text)
}

fn slug(title: &str) -> String {
    let mut clean = title
        .chars()
        .take(90)
        .map(|c| {
            if c.is_control() || r#"\/:*?"<>|"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect::<String>();
    // 为序号、扩展名及回收站前缀预留字节，避免截断多字节字符。
    while clean.len() > 200 {
        clean.pop();
    }
    let part = clean.trim_matches([' ', '.']);
    let stem = part
        .split('.')
        .next()
        .unwrap_or_default()
        .trim()
        .to_uppercase();
    if part.is_empty() {
        "Note".into()
    } else if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4)
    {
        format!("_{part}")
    } else {
        part.into()
    }
}

// 先写同一目录的临时文件。仅在目标仍与读取时一致时发布，不覆盖刚出现的同名文件。
fn write(path: &Path, text: &str, expected: Option<&str>) -> io::Result<String> {
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(text.as_bytes())?;
    temp.as_file().sync_data()?;
    if let Some(base) = expected {
        if hash(&read(path)?) != base {
            return Err(io::ErrorKind::WouldBlock.into());
        }
        temp.persist(path).map_err(|e| e.error)?;
    } else {
        temp.persist_noclobber(path).map_err(|e| e.error)?;
    }
    stamp(&fs::metadata(path)?)
}

fn archive(root: &Path, file: &str, base: &str) -> io::Result<()> {
    let trash = root.join(".ai-ask-trash");
    if !trash.try_exists()? {
        fs::create_dir(&trash)?;
    }
    if linked(&fs::symlink_metadata(&trash)?) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let path = root.join(file);
    if hash(&read(&path)?) != base {
        return Err(io::ErrorKind::WouldBlock.into());
    }
    fs::rename(
        path,
        trash.join(format!(
            "{}-{}",
            Uuid::new_v4(),
            Path::new(file).file_name().unwrap().to_string_lossy()
        )),
    )
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn imported(title: &str, text: String, owner: &Option<String>) -> Value {
    let time = now();
    let mut note = json!({"id":Uuid::new_v4().to_string(),"title":title,"content":text,"color":"sunny","visible":false,
        "createdAt":time,"updatedAt":time,"deletedAt":null,"bounds":{"x":120,"y":120,"width":320,"height":280},
        "sync":{"dirty":true,"lastSyncedAt":null}});
    if let Some(owner) = owner {
        note["sync"]["ownerId"] = json!(owner)
    }
    note
}

fn external_edit(note: &mut Value, title: &str, text: String) {
    if note["sync"]["dirty"] != true {
        note["sync"]["base"] = json!({"id":note["id"],"user_id":"","title":note["title"],"content":note["content"],
            "bounds":{"visible":note["visible"]},"color":note["color"],"created_at":note["createdAt"],
            "updated_at":note["updatedAt"],"deleted_at":null});
    }
    note["title"] = json!(title);
    note["content"] = Value::String(text);
    note["updatedAt"] = json!(now().max(note_revision(note).unwrap_or(0) + 1));
    note["sync"]["dirty"] = json!(true);
}

fn title_of(file: &str) -> &str {
    Path::new(file)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Note")
}

fn filename(stem: &str, n: usize) -> String {
    if n == 1 {
        format!("{stem}.md")
    } else {
        format!("{stem} ({n}).md")
    }
}

// std::fs::rename 会替换目标。这里必须在操作系统执行移动时仍保证不覆盖。
#[cfg(windows)]
fn move_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    use windows::{core::HSTRING, Win32::Storage::FileSystem::MoveFileW};
    let source = HSTRING::from(from.as_os_str());
    let target = HSTRING::from(to.as_os_str());
    // 两个 UTF-16 字符串的生命周期覆盖整个同步调用。
    unsafe { MoveFileW(&source, &target) }
        .map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xffff))
}

#[cfg(not(windows))]
fn move_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    // 文件始终在同一目录。先排他创建新名称，保留原字节和权限。
    fs::hard_link(from, to)?;
    fs::remove_file(from)
}

fn rename_document(
    dir: &Path,
    file: &str,
    title: &str,
    reserved: &HashSet<String>,
) -> io::Result<String> {
    let stem = slug(title);
    let source = dir.join(file);
    for n in 1..=100_000 {
        let target = Path::new(file).with_file_name(filename(&stem, n));
        let relative = target.to_string_lossy().into_owned();
        if relative == file {
            return Ok(relative);
        }
        if reserved.contains(&relative) {
            continue;
        }
        let destination = dir.join(target);
        if !relative.eq_ignore_ascii_case(file) && destination.try_exists()? {
            continue;
        }
        match move_exclusive(&source, &destination) {
            Ok(()) => return Ok(relative),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

fn export(
    dir: &Path,
    note: &Value,
    files: &mut BTreeMap<String, String>,
    index: &mut Library,
) -> io::Result<()> {
    let title = note["title"].as_str().unwrap_or_default();
    let text = note["content"].as_str().ok_or(io::ErrorKind::InvalidData)?;
    let base = hash(text);
    let stem = slug(title);
    for n in 1..=100_000 {
        let file = filename(&stem, n);
        let path = dir.join(&file);
        let stamp = if let Some(stamp) = files.get(&file) {
            if !read(&path).is_ok_and(|v| v == text) {
                continue;
            }
            stamp.clone()
        } else {
            if path.try_exists()? {
                continue;
            }
            match write(&path, text, None) {
                Ok(stamp) => stamp,
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        };
        files.remove(&file);
        index.entries.insert(
            note["id"].as_str().unwrap().into(),
            Entry {
                file,
                base,
                title: title.into(),
                stamp,
                revision: note_revision(note).unwrap(),
            },
        );
        return Ok(());
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

fn reconcile(
    index: &mut Library,
    notes: &mut Vec<Value>,
    force: bool,
    restore: Option<&str>,
    conflict_label: &str,
) -> Result<Report, &'static str> {
    let mut report = Report {
        root: index.root.clone(),
        ..Default::default()
    };
    let dir = PathBuf::from(&index.root);
    if !dir.is_absolute() || !dir.is_dir() || linked(&fs::symlink_metadata(&dir).map_err(|_| IO)?) {
        return Err("folder");
    }
    let mut files = BTreeMap::new();
    scan(&dir, &dir, &mut files, 0).map_err(|_| IO)?;
    let mut seen = HashSet::new();
    let mut current = vec![];
    // 出现重复 ID 或损坏的已映射数据时暂停整轮，禁止把同一文件重新分给其他账号。
    for (i, note) in notes.iter().enumerate() {
        let id = note["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or(INVALID)?;
        if !seen.insert(id.to_owned()) {
            return Err(INVALID);
        }
        if note["kind"] == "todo" {
            continue;
        }
        let owner = note["sync"]["ownerId"].as_str();
        if owner.is_some() && owner != index.owner.as_deref() {
            if index.entries.contains_key(id) {
                return Err("owner");
            }
            continue;
        }
        if note_revision(note).is_none()
            || !note["content"].is_string()
            || !note["sync"].is_object()
        {
            return Err(INVALID);
        }
        current.push((i, id.to_owned()));
    }
    let mut reserved = HashSet::new();
    for (id, e) in &index.entries {
        if !seen.contains(id) || !reserved.insert(e.file.clone()) {
            return Err(INVALID);
        }
    }
    let mut moved: HashMap<String, Vec<String>> = HashMap::new();
    if index.entries.values().any(|e| !files.contains_key(&e.file)) {
        for name in files.keys().filter(|name| !reserved.contains(*name)) {
            if let Ok(text) = read(&dir.join(name)) {
                moved.entry(hash(&text)).or_default().push(name.clone())
            }
        }
    }
    let mut new = vec![];
    let initial = notes.len();
    for (i, id) in current {
        let note = &mut notes[i];
        let deleted = !note["deletedAt"].is_null();
        let Some(mut entry) = index.entries.remove(&id) else {
            if !deleted {
                new.push(i)
            }
            continue;
        };
        let revision = note_revision(note).unwrap();
        let mut renamed = false;
        let mut file = entry.file.clone();
        if !files.contains_key(&file) {
            if let Some(matches) = moved.get_mut(&entry.base).filter(|v| v.len() == 1) {
                file = matches.pop().unwrap();
                renamed = true;
            } else {
                if !deleted {
                    if restore == Some(&id) {
                        new.push(i)
                    } else {
                        report.missing.push(id.clone());
                        index.entries.insert(id, entry);
                    }
                }
                continue;
            }
        }
        let stamp = files.remove(&file).ok_or(INVALID)?;
        if !force && !renamed && !deleted && revision == entry.revision && entry.stamp == stamp {
            index.entries.insert(id, entry);
            continue;
        }
        let path = dir.join(&file);
        let disk = match read(&path) {
            Ok(v) => v,
            Err(_) => {
                report.skipped += 1;
                index.entries.insert(id, entry);
                continue;
            }
        };
        let digest = hash(&disk);
        let local = hash(note["content"].as_str().ok_or(INVALID)?);
        let title = note["title"].as_str().unwrap_or_default().to_string();
        if deleted && digest == entry.base {
            archive(&dir, &file, &digest).map_err(|_| IO)?;
            continue;
        }
        if deleted || (local != entry.base && digest != entry.base && local != digest) {
            let copy = imported(
                &format!("{} ({conflict_label})", title_of(&file)),
                disk,
                &index.owner,
            );
            let copy_id = copy["id"].as_str().unwrap().to_owned();
            report.conflicts.push(copy_id.clone());
            // 文件原件归属副本。应用中的并行编辑另存，不覆盖外部版本。
            index.entries.insert(
                copy_id,
                Entry {
                    file,
                    stamp,
                    base: digest,
                    title: copy["title"].as_str().unwrap().into(),
                    revision: note_revision(&copy).unwrap(),
                },
            );
            notes.push(copy);
            if !deleted {
                new.push(i)
            }
            continue;
        }
        let next_title = if renamed && title == entry.title {
            title_of(&file)
        } else {
            &title
        };
        if (digest != entry.base && local != digest) || next_title != title {
            let next = if digest == entry.base {
                note["content"].as_str().unwrap().to_owned()
            } else {
                disk
            };
            external_edit(note, next_title, next);
            report.changed = true;
        }
        let text = note["content"].as_str().unwrap();
        entry.base = hash(text);
        entry.stamp = if entry.base != digest {
            write(&path, text, Some(&digest)).map_err(|_| IO)?
        } else {
            stamp
        };
        let name = next_title.to_string();
        // 只有应用侧标题发生变化才改名，不反向撤销外部改名或批量改写历史路径。
        if title != entry.title {
            file = rename_document(&dir, &file, &title, &reserved).map_err(|_| IO)?;
        }
        entry.title = name;
        entry.revision = note_revision(note).unwrap();
        entry.file = file;
        index.entries.insert(id, entry);
    }
    for i in new {
        export(&dir, &notes[i], &mut files, index).map_err(|_| IO)?;
    }
    for (file, stamp) in files {
        let Ok(text) = read(&dir.join(&file)) else {
            report.skipped += 1;
            continue;
        };
        let title = title_of(&file).to_owned();
        let base = hash(&text);
        let note = imported(&title, text, &index.owner);
        index.entries.insert(
            note["id"].as_str().unwrap().into(),
            Entry {
                file,
                base,
                title,
                stamp,
                revision: note_revision(&note).unwrap(),
            },
        );
        notes.push(note);
    }
    report.changed |= initial != notes.len();
    report.files = index
        .entries
        .iter()
        .map(|(id, e)| (id.clone(), e.file.clone()))
        .collect();
    Ok(report)
}

#[tauri::command]
pub(crate) async fn knowledge_sync(
    view: Webview,
    state: State<'_, DesktopNoteWindows>,
    owner: Option<String>,
    root: Option<String>,
    force: bool,
    restore: Option<String>,
    conflict_label: String,
) -> Result<Report, String> {
    if view.label() != "main" {
        return Err("forbidden".into());
    }
    let app = view.app_handle().clone();
    let _guard = state.persistence.lock().await;
    tauri::async_runtime::spawn_blocking(move || -> Result<Report, &'static str> {
        let store = app.store(STORE_PATH).map_err(|_| IO)?;
        let original = store.get(INDEX);
        let mut index: Library = match original.as_ref() {
            None => Library::default(),
            Some(value) => serde_json::from_value(value.clone()).map_err(|_| INVALID)?,
        };
        if !index.root.is_empty() && index.owner != owner {
            if index.owner.is_none() && owner.is_some() {
                // 本机首次登录，已归属另一账号的记录仍由 reconcile 拒绝。
                index.owner = owner.clone();
            } else {
                return Ok(Report {
                    blocked: true,
                    ..Default::default()
                });
            }
        }
        if let Some(dir) = root {
            let path = Path::new(dir.trim());
            if !dir.is_empty() && (!path.is_absolute() || !path.is_dir() || path.parent().is_none())
            {
                return Err("folder");
            }
            let root = if dir.is_empty() {
                String::new()
            } else {
                path.to_string_lossy().into_owned()
            };
            if root != index.root {
                index = Library {
                    root,
                    owner,
                    entries: Default::default(),
                }
            }
        }
        if index.root.is_empty() && original.is_none() {
            return Ok(Report::default());
        }
        let prior = store.get(NOTES_KEY);
        let mut notes = match &prior {
            None => vec![],
            Some(Value::Array(rows)) => rows.clone(),
            _ => return Err(INVALID),
        };
        let report = if index.root.is_empty() {
            Report::default()
        } else {
            reconcile(
                &mut index,
                &mut notes,
                force,
                restore.as_deref(),
                &conflict_label,
            )?
        };
        let next = serde_json::to_value(index).map_err(|_| INVALID)?;
        if report.changed || Some(&next) != original.as_ref() {
            store.set(INDEX, next);
            if report.changed {
                store.set(NOTES_KEY, Value::Array(notes));
            }
            if store.save().is_err() {
                for (key, old) in [(NOTES_KEY, prior), (INDEX, original)] {
                    match old {
                        Some(v) => store.set(key, v),
                        None => {
                            store.delete(key);
                        }
                    }
                }
                return Err(IO);
            }
        }
        Ok(report)
    })
    .await
    .map_err(|_| IO.to_owned())?
    .map_err(str::to_owned)
}

// 一次往返取回批量窗口布局，避免每次加载知识库都按文档数量发 IPC。
#[tauri::command]
pub(crate) fn note_window_bounds(
    app: AppHandle,
    ids: Vec<String>,
) -> Result<HashMap<String, Value>, String> {
    let store = app.store(STORE_PATH).map_err(|_| IO.to_owned())?;
    Ok(ids
        .into_iter()
        .filter_map(|id| store.get(format!("note_bounds_{id}")).map(|v| (id, v)))
        .collect())
}

#[cfg(windows)]
fn choose_directory() -> windows::core::Result<String> {
    use windows::Win32::{System::Com::*, UI::Shell::*};
    // 在单独的 STA 线程上打开系统目录选择器，用户取消时不更改设置。
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let result = (|| {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(
                FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR,
            )?;
            dialog.Show(None)?;
            let name = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let path = name.to_string();
            CoTaskMemFree(Some(name.0.cast()));
            Ok(path?)
        })();
        CoUninitialize();
        result
    }
}

#[tauri::command]
pub(crate) async fn knowledge_pick(view: Webview) -> Option<String> {
    if view.label() != "main" {
        return None;
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| {
            std::thread::spawn(choose_directory).join().ok()?.ok()
        })
        .await
        .ok()
        .flatten()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg(test)]
mod tests;
