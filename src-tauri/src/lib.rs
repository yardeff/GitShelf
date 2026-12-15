mod scanner;

use scanner::{
    checkout_branch, inspect_commit_diff, inspect_file_diff, inspect_git_details,
    list_local_branches, scan_directory, GitDetails, ScanResult,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::Manager;

#[derive(Debug, Default, Serialize, Deserialize)]
struct AppSettings {
    root_path: Option<String>,
}

fn settings_file_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Не удалось определить папку настроек: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Не удалось создать папку настроек: {e}"))?;
    Ok(dir.join("settings.json"))
}

#[tauri::command]
fn get_saved_root(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = settings_file_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(&path).map_err(|e| format!("Ошибка чтения настроек: {e}"))?;
    let settings: AppSettings = serde_json::from_str(&content).unwrap_or_default();
    Ok(settings.root_path)
}

#[tauri::command]
fn set_saved_root(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let file_path = settings_file_path(&app)?;
    let settings = AppSettings {
        root_path: Some(path),
    };
    let json = serde_json::to_string_pretty(&settings)
        .map_err(|e| format!("Ошибка сериализации настроек: {e}"))?;
    fs::write(file_path, json).map_err(|e| format!("Ошибка записи настроек: {e}"))?;
    Ok(())
}

#[tauri::command]
async fn scan_root(path: String) -> Result<ScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || scan_directory(PathBuf::from(path).as_path()))
        .await
        .map_err(|e| format!("Ошибка фонового сканирования: {e}"))?
}

#[tauri::command]
fn open_in_explorer(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err("Папка больше не существует".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Не удалось открыть Проводник: {e}"))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Не удалось открыть Finder: {e}"))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Не удалось открыть папку: {e}"))?;
    }

    Ok(())
}

#[tauri::command]
fn open_in_terminal(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err("Папка больше не существует".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        if std::process::Command::new("wt")
            .arg("-d")
            .arg(&target)
            .spawn()
            .is_err()
        {
            std::process::Command::new("cmd")
                .args(["/c", "start", "", "/D"])
                .arg(&target)
                .arg("powershell")
                .spawn()
                .map_err(|e| format!("Не удалось открыть терминал: {e}"))?;
        }
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-a", "Terminal"])
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Не удалось открыть Terminal: {e}"))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("x-terminal-emulator")
            .current_dir(&target)
            .spawn()
            .map_err(|e| format!("Не удалось открыть терминал: {e}"))?;
    }

    Ok(())
}

#[tauri::command]
async fn get_git_details(path: String, has_upstream: bool) -> Result<GitDetails, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inspect_git_details(PathBuf::from(path).as_path(), has_upstream)
    })
    .await
    .map_err(|e| format!("Ошибка чтения деталей Git: {e}"))?
}

#[tauri::command]
async fn get_commit_diff(path: String, hash: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inspect_commit_diff(PathBuf::from(path).as_path(), &hash)
    })
    .await
    .map_err(|e| format!("Ошибка чтения diff коммита: {e}"))?
}

#[tauri::command]
async fn get_file_diff(path: String, file_path: String, code: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inspect_file_diff(PathBuf::from(path).as_path(), &file_path, &code)
    })
    .await
    .map_err(|e| format!("Ошибка чтения diff файла: {e}"))?
}

#[tauri::command]
async fn list_branches(path: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_local_branches(PathBuf::from(path).as_path())
    })
    .await
    .map_err(|e| format!("Failed to list branches: {e}"))?
}

#[tauri::command]
async fn switch_branch(path: String, branch: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        checkout_branch(PathBuf::from(path).as_path(), &branch)
    })
    .await
    .map_err(|e| format!("Failed to switch branch: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_saved_root,
            set_saved_root,
            scan_root,
            open_in_explorer,
            open_in_terminal,
            get_git_details,
            get_commit_diff,
            get_file_diff,
            list_branches,
            switch_branch
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
