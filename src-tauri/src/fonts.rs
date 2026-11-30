//! The font families installed on this computer, for the font picker in
//! Settings > Appearance. The webviews Tauri uses on macOS and Linux have no
//! `queryLocalFonts()`, and on Windows it would ask for a permission, so the
//! desktop app lists the system's fonts itself.

/// Distinct family names, sorted case-insensitively. Families whose name starts
/// with `.` are macOS interface faces that web content cannot use.
pub fn family_names(db: &fontdb::Database) -> Vec<String> {
    let mut names: Vec<String> = db
        .faces()
        .flat_map(|face| face.families.iter().map(|(name, _)| name.trim().to_string()))
        .filter(|name| !name.is_empty() && !name.starts_with('.'))
        .collect();
    names.sort_by_key(|name| name.to_lowercase());
    names.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    names
}

/// Lists the system's font families. Scanning the font directories reads every
/// font file's header, so it runs off the async runtime's worker threads.
#[tauri::command]
pub async fn list_font_families() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        family_names(&db)
    })
    .await
    .map_err(|error| format!("{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_distinct_sorted_and_usable() {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        let names = family_names(&db);
        let mut sorted = names.clone();
        sorted.sort_by_key(|name| name.to_lowercase());
        assert_eq!(names, sorted);
        for pair in names.windows(2) {
            assert!(!pair[0].eq_ignore_ascii_case(&pair[1]));
        }
        assert!(names.iter().all(|name| !name.is_empty() && !name.starts_with('.')));
    }
}
