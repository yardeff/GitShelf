use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const MAX_SCAN_DEPTH: usize = 6;

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
    "dist",
    "build",
    "out",
    ".cargo",
    ".idea",
    ".vs",
    "$RECYCLE.BIN",
    "System Volume Information",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GitStatusKind {
    NoGit,
    Synced,
    Unpushed,
    Dirty,
    Behind,
    LocalOnly,
    EmptyRepo,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitInfo {
    pub branch: Option<String>,
    pub has_remote: bool,
    pub has_upstream: bool,
    pub ahead: usize,
    pub behind: usize,
    pub dirty_count: usize,
    pub status: GitStatusKind,
    pub error: Option<String>,
    pub remote_url: Option<String>,
    pub last_commit_ts: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileItem {
    pub code: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitItem {
    pub hash: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDetails {
    pub files: Vec<GitFileItem>,
    pub commits: Vec<GitCommitItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderNode {
    pub name: String,
    pub path: String,
    pub has_git: bool,
    pub git: Option<GitInfo>,
    pub children: Vec<FolderNode>,
    pub nested_git_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSummary {
    pub total_top_folders: usize,
    pub git_repos: usize,
    pub no_git_folders: usize,
    pub synced_repos: usize,
    pub unpushed_repos: usize,
    pub dirty_repos: usize,
    pub local_only_repos: usize,
    pub nested_git_repos: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub root_path: String,
    pub nodes: Vec<FolderNode>,
    pub summary: ScanSummary,
}

fn should_skip_dir(name: &str) -> bool {
    SKIP_DIRS.iter().any(|skip| skip.eq_ignore_ascii_case(name))
}

fn run_git(repo_path: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(repo_path)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("LC_ALL", "C");

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to run git: {e}"))?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            format!("git exited with status {}", output.status)
        } else {
            stderr
        })
    }
}

fn normalize_remote_to_https(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }

    let url = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("https://{}", rest)
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{}", rest)
    } else if let Some(rest) = trimmed.strip_prefix("ssh://") {
        let without_user = rest.split_once('@').map(|(_, r)| r).unwrap_or(rest);
        let (host, path) = without_user.split_once('/')?;
        let clean_host = host.split(':').next().unwrap_or(host);
        format!("https://{clean_host}/{path}")
    } else if let Some(rest) = trimmed.strip_prefix("git@") {
        let (host, path) = rest.split_once(':')?;
        format!("https://{host}/{path}")
    } else {
        return None;
    };

    Some(url.trim_end_matches(".git").to_string())
}

pub fn inspect_git_repo(repo_path: &Path) -> GitInfo {
    let status_out = match run_git(repo_path, &["status", "--porcelain=v2", "--branch"]) {
        Ok(out) => out,
        Err(err) => {
            return GitInfo {
                branch: None,
                has_remote: false,
                has_upstream: false,
                ahead: 0,
                behind: 0,
                dirty_count: 0,
                status: GitStatusKind::Error,
                error: Some(err),
                remote_url: None,
                last_commit_ts: None,
            };
        }
    };

    let mut branch: Option<String> = None;
    let mut is_initial = false;
    let mut has_upstream = false;
    let mut ahead: usize = 0;
    let mut behind: usize = 0;
    let mut dirty_count: usize = 0;

    for line in status_out.lines() {
        if let Some(rest) = line.strip_prefix("# branch.oid ") {
            if rest.trim() == "(initial)" {
                is_initial = true;
            }
        } else if let Some(rest) = line.strip_prefix("# branch.head ") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                branch = Some(trimmed.to_string());
            }
        } else if line.starts_with("# branch.upstream ") {
            has_upstream = true;
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            for part in rest.split_whitespace() {
                if let Some(a) = part.strip_prefix('+') {
                    ahead = a.parse::<usize>().unwrap_or(0);
                } else if let Some(b) = part.strip_prefix('-') {
                    behind = b.parse::<usize>().unwrap_or(0);
                }
            }
        } else if !line.starts_with('#') && !line.trim().is_empty() {
            dirty_count += 1;
        }
    }

    let remotes_out = run_git(repo_path, &["remote"]).unwrap_or_default();
    let first_remote = remotes_out.lines().next().map(str::trim).filter(|s| !s.is_empty());
    let has_remote = first_remote.is_some();

    let remote_url = if has_remote {
        let preferred = if remotes_out.lines().any(|r| r.trim() == "origin") {
            "origin"
        } else {
            first_remote.unwrap_or("origin")
        };
        run_git(repo_path, &["remote", "get-url", preferred])
            .ok()
            .and_then(|raw| normalize_remote_to_https(&raw))
    } else {
        None
    };

    let last_commit_ts = if !is_initial {
        run_git(repo_path, &["log", "-1", "--format=%ct"])
            .ok()
            .and_then(|s| s.trim().parse::<i64>().ok())
    } else {
        None
    };

    let status = if !has_remote {
        GitStatusKind::LocalOnly
    } else if is_initial && dirty_count == 0 {
        GitStatusKind::EmptyRepo
    } else if ahead > 0 {
        GitStatusKind::Unpushed
    } else if !has_upstream && !is_initial {
        // Branch has commits and repo has a remote, but this branch has never been pushed/tracked.
        GitStatusKind::Unpushed
    } else if dirty_count > 0 {
        GitStatusKind::Dirty
    } else if behind > 0 {
        GitStatusKind::Behind
    } else {
        GitStatusKind::Synced
    };

    GitInfo {
        branch,
        has_remote,
        has_upstream,
        ahead,
        behind,
        dirty_count,
        status,
        error: None,
        remote_url,
        last_commit_ts,
    }
}

struct RawNode {
    name: String,
    path: PathBuf,
    has_git: bool,
    children: Vec<RawNode>,
}

fn scan_dir_tree(
    dir: &Path,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
) -> Vec<RawNode> {
    if depth > MAX_SCAN_DEPTH {
        return Vec::new();
    }

    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };

    let mut dirs: Vec<(String, PathBuf)> = entries
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| {
            let file_type = entry.file_type().ok()?;
            // Skip symlinks/junctions to prevent cycles.
            if file_type.is_symlink() || !file_type.is_dir() {
                return None;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if should_skip_dir(&name) {
                return None;
            }
            Some((name, entry.path()))
        })
        .collect();

    dirs.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));

    let mut result = Vec::new();

    for (name, path) in dirs {
        if let Ok(canon) = fs::canonicalize(&path) {
            if !visited.insert(canon) {
                continue;
            }
        }

        let has_git = path.join(".git").exists();
        let children = scan_dir_tree(&path, depth + 1, visited);

        // Depth 1: keep every folder inside the selected root.
        // Depth > 1: keep only folders that have .git or contain nested .git repos.
        if depth == 1 || has_git || !children.is_empty() {
            result.push(RawNode {
                name,
                path,
                has_git,
                children,
            });
        }
    }

    result
}

fn collect_git_paths(nodes: &[RawNode], out: &mut Vec<PathBuf>) {
    for node in nodes {
        if node.has_git {
            out.push(node.path.clone());
        }
        collect_git_paths(&node.children, out);
    }
}

fn build_folder_nodes(
    raw_nodes: Vec<RawNode>,
    git_map: &std::collections::HashMap<PathBuf, GitInfo>,
    depth: usize,
    summary: &mut ScanSummary,
) -> (Vec<FolderNode>, usize) {
    let mut nodes = Vec::with_capacity(raw_nodes.len());
    let mut subtree_git_count = 0usize;

    for raw in raw_nodes {
        let (children, child_git_count) =
            build_folder_nodes(raw.children, git_map, depth + 1, summary);

        let git = if raw.has_git {
            git_map.get(&raw.path).cloned()
        } else {
            None
        };

        if depth == 1 {
            summary.total_top_folders += 1;
            if !raw.has_git {
                summary.no_git_folders += 1;
            }
        } else if raw.has_git {
            summary.nested_git_repos += 1;
        }

        if let Some(ref info) = git {
            summary.git_repos += 1;
            match info.status {
                GitStatusKind::Synced => summary.synced_repos += 1,
                GitStatusKind::Unpushed => summary.unpushed_repos += 1,
                GitStatusKind::Dirty => summary.dirty_repos += 1,
                GitStatusKind::LocalOnly => summary.local_only_repos += 1,
                _ => {}
            }
        }

        let total_here = usize::from(raw.has_git) + child_git_count;
        subtree_git_count += total_here;

        nodes.push(FolderNode {
            name: raw.name,
            path: raw.path.to_string_lossy().into_owned(),
            has_git: raw.has_git,
            git,
            children,
            nested_git_count: child_git_count,
        });
    }

    (nodes, subtree_git_count)
}

pub fn scan_directory(root_path: &Path) -> Result<ScanResult, String> {
    if !root_path.exists() {
        return Err("Выбранная папка не существует".to_string());
    }
    if !root_path.is_dir() {
        return Err("Указанный путь не является папкой".to_string());
    }

    let mut visited = HashSet::new();
    if let Ok(canon) = fs::canonicalize(root_path) {
        visited.insert(canon);
    }

    let raw_tree = scan_dir_tree(root_path, 1, &mut visited);

    let mut git_paths = Vec::new();
    collect_git_paths(&raw_tree, &mut git_paths);

    // Inspect all git repos in parallel using bounded worker threads.
    let worker_count = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 8))
        .unwrap_or(4);

    let results_mutex = std::sync::Mutex::new(std::collections::HashMap::new());
    let next_idx = std::sync::atomic::AtomicUsize::new(0);

    std::thread::scope(|s| {
        for _ in 0..worker_count.min(git_paths.len().max(1)) {
            s.spawn(|| loop {
                let idx = next_idx.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some(path) = git_paths.get(idx) else {
                    break;
                };
                let info = inspect_git_repo(path);
                if let Ok(mut map) = results_mutex.lock() {
                    map.insert(path.clone(), info);
                }
            });
        }
    });

    let git_map = results_mutex
        .into_inner()
        .unwrap_or_default();

    let mut summary = ScanSummary {
        total_top_folders: 0,
        git_repos: 0,
        no_git_folders: 0,
        synced_repos: 0,
        unpushed_repos: 0,
        dirty_repos: 0,
        local_only_repos: 0,
        nested_git_repos: 0,
    };

    let (nodes, _) = build_folder_nodes(raw_tree, &git_map, 1, &mut summary);

    Ok(ScanResult {
        root_path: root_path.to_string_lossy().into_owned(),
        nodes,
        summary,
    })
}

pub fn inspect_git_details(repo_path: &Path, has_upstream: bool) -> Result<GitDetails, String> {
    let status_out = run_git(repo_path, &["status", "--porcelain=v1", "-uall"])?;
    let files = status_out
        .lines()
        .filter(|l| l.len() >= 4)
        .map(|line| {
            let code = line[..2].trim().to_string();
            let path = line[3..].trim().to_string();
            GitFileItem { code, path }
        })
        .collect();

    let log_args: &[&str] = if has_upstream {
        &["log", "@{u}..HEAD", "--format=%h%x09%s", "-n", "50"]
    } else {
        &["log", "--not", "--remotes", "--format=%h%x09%s", "-n", "50"]
    };

    let commits = match run_git(repo_path, log_args) {
        Ok(out) => out
            .lines()
            .filter_map(|line| {
                let (hash, message) = line.split_once('\t')?;
                Some(GitCommitItem {
                    hash: hash.trim().to_string(),
                    message: message.trim().to_string(),
                })
            })
            .collect(),
        Err(_) => Vec::new(),
    };

    Ok(GitDetails { files, commits })
}

fn truncate_diff(text: String) -> String {
    const MAX_LINES: usize = 2000;
    let mut out = String::new();
    let mut count = 0usize;
    for line in text.lines() {
        if count >= MAX_LINES {
            out.push_str("\n... (diff truncated at 2000 lines)");
            break;
        }
        if count > 0 {
            out.push('\n');
        }
        out.push_str(line);
        count += 1;
    }
    out
}

pub fn inspect_commit_diff(repo_path: &Path, hash: &str) -> Result<String, String> {
    let out = run_git(
        repo_path,
        &["show", "--no-color", "--stat", "--patch", hash],
    )?;
    Ok(truncate_diff(out))
}

pub fn inspect_file_diff(repo_path: &Path, file_path: &str, code: &str) -> Result<String, String> {
    if code == "??" {
        let full = repo_path.join(file_path);
        let bytes = fs::read(&full).map_err(|e| format!("Failed to read file: {e}"))?;
        if bytes.iter().take(4096).any(|&b| b == 0) {
            return Ok("[Binary file]".to_string());
        }
        let content = String::from_utf8_lossy(&bytes);
        let formatted: Vec<String> = content.lines().map(|l| format!("+{l}")).collect();
        return Ok(truncate_diff(formatted.join("\n")));
    }

    let out = match run_git(repo_path, &["diff", "HEAD", "--no-color", "--", file_path]) {
        Ok(s) if !s.trim().is_empty() => s,
        _ => {
            let unstaged = run_git(repo_path, &["diff", "--no-color", "--", file_path])
                .unwrap_or_default();
            if !unstaged.trim().is_empty() {
                unstaged
            } else {
                run_git(
                    repo_path,
                    &["diff", "--cached", "--no-color", "--", file_path],
                )
                .unwrap_or_default()
            }
        }
    };

    if out.trim().is_empty() {
        Ok("[No text changes or binary file]".to_string())
    } else {
        Ok(truncate_diff(out))
    }
}

pub fn list_local_branches(repo_path: &Path) -> Result<Vec<String>, String> {
    let out = run_git(
        repo_path,
        &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
    )?;
    let mut branches: Vec<String> = out
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    branches.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
    Ok(branches)
}

pub fn checkout_branch(repo_path: &Path, branch: &str) -> Result<(), String> {
    run_git(repo_path, &["switch", branch])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_test_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("gitshelf_test_{label}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn git_ok(dir: &Path, args: &[&str]) {
        let out = run_git(dir, args).unwrap_or_else(|e| panic!("git {:?} failed: {}", args, e));
        let _ = out;
    }

    fn init_repo_with_commit(dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        git_ok(dir, &["init", "-b", "main"]);
        git_ok(dir, &["config", "user.email", "test@example.com"]);
        git_ok(dir, &["config", "user.name", "Test User"]);
        fs::write(dir.join("README.md"), "# test\n").unwrap();
        git_ok(dir, &["add", "."]);
        git_ok(dir, &["commit", "-m", "initial"]);
    }

    #[test]
    fn scans_folders_statuses_and_nested_git() {
        let root = temp_test_dir("scan");
        let bare_remote_parent = temp_test_dir("remotes");

        // 1. Plain folder without git
        fs::create_dir_all(root.join("plain-folder")).unwrap();

        // 2. Local-only git repo (no remote)
        let local_repo = root.join("local-only");
        init_repo_with_commit(&local_repo);

        // 3. Synced repo (with local bare remote)
        let bare_synced = bare_remote_parent.join("synced.git");
        fs::create_dir_all(&bare_synced).unwrap();
        git_ok(&bare_synced, &["init", "--bare", "-b", "main"]);

        let synced_repo = root.join("synced-app");
        init_repo_with_commit(&synced_repo);
        git_ok(
            &synced_repo,
            &["remote", "add", "origin", bare_synced.to_str().unwrap()],
        );
        git_ok(&synced_repo, &["push", "-u", "origin", "main"]);

        // 4. Unpushed repo + nested git-in-git inside it
        let bare_unpushed = bare_remote_parent.join("unpushed.git");
        fs::create_dir_all(&bare_unpushed).unwrap();
        git_ok(&bare_unpushed, &["init", "--bare", "-b", "main"]);

        let unpushed_repo = root.join("unpushed-app");
        init_repo_with_commit(&unpushed_repo);
        git_ok(
            &unpushed_repo,
            &["remote", "add", "origin", bare_unpushed.to_str().unwrap()],
        );
        git_ok(&unpushed_repo, &["push", "-u", "origin", "main"]);

        // Add an unpushed commit
        fs::write(unpushed_repo.join("new.txt"), "hello").unwrap();
        git_ok(&unpushed_repo, &["add", "new.txt"]);
        git_ok(&unpushed_repo, &["commit", "-m", "unpushed work"]);

        // Nested git repo inside unpushed-app/packages/inner-git
        let inner_git = unpushed_repo.join("packages").join("inner-git");
        init_repo_with_commit(&inner_git);
        fs::write(inner_git.join("dirty.txt"), "unsaved").unwrap();

        let result = scan_directory(&root).unwrap();

        assert_eq!(result.summary.total_top_folders, 4);
        assert_eq!(result.summary.no_git_folders, 1);
        assert_eq!(result.summary.local_only_repos, 2); // local-only + inner-git
        assert_eq!(result.summary.synced_repos, 1);
        assert_eq!(result.summary.unpushed_repos, 1);
        assert_eq!(result.summary.nested_git_repos, 1);

        let plain = result.nodes.iter().find(|n| n.name == "plain-folder").unwrap();
        assert!(!plain.has_git);
        assert!(plain.git.is_none());

        let synced = result.nodes.iter().find(|n| n.name == "synced-app").unwrap();
        assert_eq!(synced.git.as_ref().unwrap().status, GitStatusKind::Synced);

        let unpushed = result.nodes.iter().find(|n| n.name == "unpushed-app").unwrap();
        let unpushed_git = unpushed.git.as_ref().unwrap();
        assert_eq!(unpushed_git.status, GitStatusKind::Unpushed);
        assert_eq!(unpushed_git.ahead, 1);
        assert_eq!(unpushed.nested_git_count, 1);
        assert_eq!(unpushed.children.len(), 1);
        assert_eq!(unpushed.children[0].name, "packages");
        assert_eq!(unpushed.children[0].children[0].name, "inner-git");
        assert_eq!(
            unpushed.children[0].children[0].git.as_ref().unwrap().dirty_count,
            1
        );

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&bare_remote_parent);
    }

    #[test]
    fn normalizes_ssh_and_https_remotes() {
        assert_eq!(
            normalize_remote_to_https("git@github.com:yardeff/GitShelf.git").as_deref(),
            Some("https://github.com/yardeff/GitShelf")
        );
        assert_eq!(
            normalize_remote_to_https("ssh://git@github.com/yardeff/GitShelf.git").as_deref(),
            Some("https://github.com/yardeff/GitShelf")
        );
        assert_eq!(
            normalize_remote_to_https("https://github.com/yardeff/GitShelf.git").as_deref(),
            Some("https://github.com/yardeff/GitShelf")
        );
    }
}

