use super::*;

fn setup() -> (tempfile::TempDir, Library, Vec<Value>) {
    let temp = tempfile::tempdir().unwrap();
    let index = Library {
        root: temp.path().to_string_lossy().into_owned(),
        ..Default::default()
    };
    let note = imported("甲", "甲\n乙".into(), &None);
    let mut todo = imported("待办", "[]".into(), &None);
    todo["kind"] = json!("todo");
    (temp, index, vec![note, todo])
}

#[test]
fn files_roundtrip_rename_restore_and_delete() {
    let (dir, mut lib, mut notes) = setup();
    let id = notes[0]["id"].as_str().unwrap().to_owned();
    let path = dir.path().join("甲.md");
    let first = reconcile(&mut lib, &mut notes, false, None, "copy").unwrap();
    assert_eq!(first.files.len(), 1);
    assert_eq!(fs::read_to_string(&path).unwrap(), "甲\n乙");
    assert!(!dir.path().join("待办.md").exists());
    fs::write(&path, "外部").unwrap();
    assert!(
        reconcile(&mut lib, &mut notes, true, None, "copy")
            .unwrap()
            .changed
    );
    assert_eq!(notes[0]["content"], "外部");
    let renamed = dir.path().join("新名.md");
    fs::rename(path, &renamed).unwrap();
    reconcile(&mut lib, &mut notes, false, None, "copy").unwrap();
    assert_eq!(notes[0]["title"], "新名");
    fs::remove_file(&renamed).unwrap();
    assert_eq!(
        reconcile(&mut lib, &mut notes, false, None, "copy")
            .unwrap()
            .missing,
        vec![id.clone()]
    );
    assert!(!renamed.exists());
    reconcile(&mut lib, &mut notes, false, Some(&id), "copy").unwrap();
    assert!(renamed.exists());
    notes[0]["deletedAt"] = json!(now());
    reconcile(&mut lib, &mut notes, false, None, "copy").unwrap();
    assert!(!renamed.exists());
    assert_eq!(
        fs::read_dir(dir.path().join(".ai-ask-trash"))
            .unwrap()
            .count(),
        1
    );
}

#[test]
fn two_writers_preserve_both_and_no_duplicates() {
    let (dir, mut lib, mut notes) = setup();
    reconcile(&mut lib, &mut notes, false, None, "copy").unwrap();
    external_edit(&mut notes[0], "甲", "应用".into());
    fs::write(dir.path().join("甲.md"), "文件").unwrap();
    let report = reconcile(&mut lib, &mut notes, true, None, "copy").unwrap();
    assert_eq!(report.conflicts.len(), 1);
    assert_eq!(notes[0]["content"], "应用");
    assert_eq!(notes[2]["content"], "文件");
    assert_eq!(read(&dir.path().join("甲.md")).unwrap(), "文件");
    assert_eq!(read(&dir.path().join("甲 (2).md")).unwrap(), "应用");
    assert!(
        !reconcile(&mut lib, &mut notes, true, None, "copy")
            .unwrap()
            .changed
    );
    assert_eq!(notes.len(), 3);
    external_edit(&mut notes[0], "甲", "更新".into());
    reconcile(&mut lib, &mut notes, false, None, "copy").unwrap();
    assert_eq!(read(&dir.path().join("甲 (2).md")).unwrap(), "更新");
}

#[test]
fn imports_nested_skips_invalid_and_isolates_accounts() {
    let (dir, mut lib, mut notes) = setup();
    lib.owner = Some("A".into());
    notes[0]["sync"]["ownerId"] = json!("B");
    fs::create_dir(dir.path().join("docs")).unwrap();
    fs::write(dir.path().join("docs/test.md"), "# title").unwrap();
    fs::write(dir.path().join("invalid.md"), [255]).unwrap();
    assert_eq!(
        reconcile(&mut lib, &mut notes, false, None, "copy")
            .unwrap()
            .skipped,
        1
    );
    assert_eq!(notes[2]["sync"]["ownerId"], "A");
    assert!(!dir.path().join("甲.md").exists());
    assert_eq!(slug("../CON"), "_CON");
    assert_eq!(slug("NUL"), "_NUL");
    notes.push(notes[2].clone());
    assert!(reconcile(&mut lib, &mut notes, false, None, "copy").is_err());
}

#[test]
fn thousand_files_repeat_scan() {
    let (dir, mut lib, mut notes) = setup();
    for i in 0..1000 {
        fs::write(dir.path().join(format!("file-{i}.md")), "# body").unwrap();
    }
    let start = std::time::Instant::now();
    reconcile(&mut lib, &mut notes, false, None, "copy").unwrap();
    let import = start.elapsed();
    let start = std::time::Instant::now();
    let report = reconcile(&mut lib, &mut notes, false, None, "copy").unwrap();
    eprintln!(
        "1000 files: initial {:?}, unchanged {:?}",
        import,
        start.elapsed()
    );
    assert_eq!(report.files.len(), 1001);
    assert!(!report.changed);
}

#[test]
fn blank_draft_gets_its_first_title_without_overwriting_a_file() {
    let (dir, mut index, mut notes) = setup();
    notes[0]["title"] = json!("");
    reconcile(&mut index, &mut notes, false, None, "copy").unwrap();
    assert!(dir.path().join("Note.md").exists());
    external_edit(&mut notes[0], "旅行", "路线".into());
    reconcile(&mut index, &mut notes, false, None, "copy").unwrap();
    assert_eq!(read(&dir.path().join("旅行.md")).unwrap(), "路线");
    assert!(!dir.path().join("Note.md").exists());
    assert_eq!(index.entries.len(), 1);
}
