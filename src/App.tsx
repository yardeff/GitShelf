import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import type {
  FolderNode,
  GitDetails,
  GitInfo,
  ScanResult,
} from "./types";
import { parseUnifiedDiff } from "./diffParser";
import {
  TEST_BRANCHES,
  TEST_DETAILS,
  TEST_DIFF_SAMPLE,
  TEST_ROOT_PATH,
  TEST_SCAN_RESULT,
} from "./mockData";
import "./App.css";

// Flip to true to preview all repo states with mock data (for screenshots).
const TEST_MODE = false;

type SortMode = "git_first" | "attention_first" | "no_git_first" | "name_asc";

const SORT_OPTIONS: { id: SortMode; label: string }[] = [
  { id: "git_first", label: "Git first" },
  { id: "attention_first", label: "Changes first" },
  { id: "no_git_first", label: "No Git first" },
  { id: "name_asc", label: "Name (A–Z)" },
];

interface ContextMenuState {
  x: number;
  y: number;
  node: FolderNode;
}

interface BranchMenuState {
  x: number;
  y: number;
  node: FolderNode;
  branches: string[];
  loading: boolean;
  switching: boolean;
}

interface DetailsModalState {
  node: FolderNode;
  loading: boolean;
  data: GitDetails | null;
  error: string | null;
}

interface ExpandedDiffState {
  key: string;
  fileName?: string;
  loading: boolean;
  text: string | null;
  error: string | null;
}

interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  url: string;
}

function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

function DiffBlock({ diff }: { diff: ExpandedDiffState }) {
  const parsedFiles = useMemo(() => {
    if (!diff.text) return [];
    return parseUnifiedDiff(diff.text, diff.fileName);
  }, [diff.text, diff.fileName]);

  if (diff.loading) {
    return <div className="diff-box diff-loading">Loading diff...</div>;
  }
  if (diff.error) {
    return <div className="diff-box diff-error">{diff.error}</div>;
  }

  if (parsedFiles.length === 0) {
    return (
      <div className="diff-box diff-loading">
        {diff.text?.trim() || "No text changes"}
      </div>
    );
  }

  return (
    <div className="split-diff-wrapper">
      {parsedFiles.map((file) => (
        <div key={file.name} className="split-file-card">
          <div className="split-file-header">
            <span className="split-file-name">{file.name}</span>
            <div className="split-file-stats">
              {file.additions > 0 && (
                <span className="stat-plus">+{file.additions}</span>
              )}
              {file.deletions > 0 && (
                <span className="stat-minus">-{file.deletions}</span>
              )}
            </div>
          </div>

          {file.hunks.map((hunk, hIdx) => (
            <div key={hIdx} className="split-hunk">
              {hIdx > 0 && <div className="split-hunk-sep" />}
              {hunk.rows.map((row, rIdx) => (
                <div key={rIdx} className="split-row">
                  <div className={`split-cell split-cell-${row.leftType}`}>
                    <span className="split-num">{row.leftNum ?? ""}</span>
                    <span className="split-code">
                      {row.leftType === "empty" ? "" : row.leftText || " "}
                    </span>
                  </div>
                  <div
                    className={`split-cell split-cell-right split-cell-${row.rightType}`}
                  >
                    <span className="split-num">{row.rightNum ?? ""}</span>
                    <span className="split-code">
                      {row.rightType === "empty" ? "" : row.rightText || " "}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function attentionWeight(node: FolderNode): number {
  if (!node.hasGit || !node.git) return 5;
  const g = node.git;
  if (g.status === "error") return 0;
  if (g.status === "unpushed" || g.dirtyCount > 0) return 1;
  if (g.status === "behind") return 2;
  if (g.status === "local_only" || g.status === "empty_repo") return 3;
  return 4;
}

function updateNodeBranch(
  nodes: FolderNode[],
  targetPath: string,
  newBranch: string
): FolderNode[] {
  return nodes.map((n) => {
    const nextChildren =
      n.children.length > 0
        ? updateNodeBranch(n.children, targetPath, newBranch)
        : n.children;
    if (n.path === targetPath && n.git) {
      return {
        ...n,
        git: { ...n.git, branch: newBranch },
        children: nextChildren,
      };
    }
    return nextChildren !== n.children ? { ...n, children: nextChildren } : n;
  });
}

function hasAnyGit(node: FolderNode): boolean {
  return node.hasGit || node.nestedGitCount > 0;
}

function sortNodes(nodes: FolderNode[], mode: SortMode): FolderNode[] {
  const sorted = [...nodes].sort((a, b) => {
    if (mode === "git_first") {
      const ga = hasAnyGit(a);
      const gb = hasAnyGit(b);
      if (ga !== gb) return ga ? -1 : 1;
      if (a.hasGit !== b.hasGit) return a.hasGit ? -1 : 1;
    } else if (mode === "no_git_first") {
      const ga = hasAnyGit(a);
      const gb = hasAnyGit(b);
      if (ga !== gb) return ga ? 1 : -1;
    } else if (mode === "attention_first") {
      const wa = attentionWeight(a);
      const wb = attentionWeight(b);
      if (wa !== wb) return wa - wb;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });

  return sorted.map((node) =>
    node.children.length > 0
      ? { ...node, children: sortNodes(node.children, mode) }
      : node
  );
}

function fileCodeLabel(code: string): { text: string; cls: string } {
  if (code === "??") return { text: "new", cls: "file-tag-new" };
  if (code.includes("D")) return { text: "deleted", cls: "file-tag-del" };
  if (code.includes("A")) return { text: "added", cls: "file-tag-new" };
  if (code.includes("R")) return { text: "renamed", cls: "file-tag-mod" };
  return { text: "modified", cls: "file-tag-mod" };
}

function formatCommitAge(ts: number | null): string | null {
  if (!ts) return null;
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  const years = Math.floor(months / 12);
  return `${years}y ago`;
}

function IconShelfLogo() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 6h16" />
      <path d="M4 12h16" />
      <path d="M4 18h10" />
      <circle cx="18" cy="18" r="2.2" />
    </svg>
  );
}

function IconFolder({ isGit }: { isGit: boolean }) {
  if (isGit) {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 7a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.6.8l1.2 1.6a2 2 0 0 0 1.6.8H19a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
        <circle cx="12" cy="13.5" r="2" />
      </svg>
    );
  }
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 7a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.6.8l1.2 1.6a2 2 0 0 0 1.6.8H19a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
    </svg>
  );
}

function IconChevron({ expanded }: { expanded: boolean }) {
  return (
    <svg
      className={`chevron-svg ${expanded ? "chevron-svg-open" : ""}`}
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

function IconBranch() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </svg>
  );
}

function IconRefresh({ spinning }: { spinning: boolean }) {
  return (
    <svg
      className={spinning ? "spin" : ""}
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  );
}

function IconFolderPick() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 7a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.6.8l1.2 1.6a2 2 0 0 0 1.6.8H19a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
    </svg>
  );
}

function IconTerminal() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </svg>
  );
}

function IconCopy() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function IconExternalLink() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
  );
}

function renderStatusBadges(
  node: FolderNode,
  onOpenDetails: (node: FolderNode) => void
) {
  if (!node.hasGit || !node.git) {
    if (node.nestedGitCount > 0) {
      return (
        <span
          className="badge badge-nested"
          title="No Git in this folder, but subfolders contain Git repositories"
        >
          <span className="badge-dot" />
          Git inside ({node.nestedGitCount})
        </span>
      );
    }
    return (
      <span className="badge badge-muted" title="Plain folder without Git">
        <span className="badge-dot" />
        No Git
      </span>
    );
  }

  const git: GitInfo = node.git;
  const badges: React.ReactNode[] = [];

  switch (git.status) {
    case "synced":
      badges.push(
        <span
          key="synced"
          className="badge badge-synced"
          title="All changes are committed and pushed"
        >
          <span className="badge-dot" />
          Synced
        </span>
      );
      break;
    case "unpushed":
      badges.push(
        <button
          key="unpushed"
          type="button"
          className="badge badge-unpushed badge-clickable"
          title="Click to inspect unpushed commits and files"
          onClick={(e) => {
            e.stopPropagation();
            onOpenDetails(node);
          }}
        >
          <span className="badge-dot" />
          {git.ahead > 0 ? `Push +${git.ahead}` : "Branch not pushed"}
        </button>
      );
      break;
    case "dirty":
      badges.push(
        <button
          key="dirty"
          type="button"
          className="badge badge-dirty badge-clickable"
          title="Click to inspect uncommitted files"
          onClick={(e) => {
            e.stopPropagation();
            onOpenDetails(node);
          }}
        >
          <span className="badge-dot" />
          Uncommitted ({git.dirtyCount})
        </button>
      );
      break;
    case "behind":
      badges.push(
        <span
          key="behind"
          className="badge badge-behind"
          title={`Remote is ahead by ${git.behind} commits`}
        >
          <span className="badge-dot" />
          Behind -{git.behind}
        </span>
      );
      break;
    case "local_only":
      badges.push(
        <span
          key="local"
          className="badge badge-local"
          title="Git initialized, no remote configured"
        >
          <span className="badge-dot" />
          Local only
        </span>
      );
      break;
    case "empty_repo":
      badges.push(
        <span
          key="empty"
          className="badge badge-local"
          title="Repository has no commits yet"
        >
          <span className="badge-dot" />
          Empty repo
        </span>
      );
      break;
    case "error":
      badges.push(
        <span
          key="error"
          className="badge badge-error"
          title={git.error ?? "Failed to read Git status"}
        >
          <span className="badge-dot" />
          Git error
        </span>
      );
      break;
    default:
      break;
  }

  if (git.status !== "dirty" && git.dirtyCount > 0) {
    badges.push(
      <button
        key="extra-dirty"
        type="button"
        className="badge badge-dirty badge-clickable"
        title="Click to inspect uncommitted files"
        onClick={(e) => {
          e.stopPropagation();
          onOpenDetails(node);
        }}
      >
        <span className="badge-dot" />
        Uncommitted ({git.dirtyCount})
      </button>
    );
  }

  if (git.status !== "behind" && git.behind > 0) {
    badges.push(
      <span
        key="extra-behind"
        className="badge badge-behind"
        title={`Behind by ${git.behind} commits`}
      >
        -{git.behind}
      </span>
    );
  }

  return badges;
}

interface FolderRowProps {
  node: FolderNode;
  depth: number;
  expanded: Record<string, boolean>;
  onToggle: (path: string) => void;
  onOpenFolder: (path: string) => void;
  onContextMenu: (e: React.MouseEvent, node: FolderNode) => void;
  onOpenDetails: (node: FolderNode) => void;
  onOpenBranchMenu: (e: React.MouseEvent, node: FolderNode) => void;
}

function FolderRow({
  node,
  depth,
  expanded,
  onToggle,
  onOpenFolder,
  onContextMenu,
  onOpenDetails,
  onOpenBranchMenu,
}: FolderRowProps) {
  const hasChildren = node.children.length > 0;
  const isExpanded = !!expanded[node.path];

  return (
    <div className="folder-branch">
      <div
        className={`folder-row ${hasChildren ? "folder-row-clickable" : ""} ${
          depth > 0 ? "folder-row-nested" : ""
        }`}
        style={{ paddingLeft: `${18 + depth * 26}px` }}
        onClick={hasChildren ? () => onToggle(node.path) : undefined}
        onDoubleClick={() => onOpenFolder(node.path)}
        onContextMenu={(e) => onContextMenu(e, node)}
        title={node.path}
      >
        <div className="folder-left">
          {hasChildren ? (
            <button
              type="button"
              className="chevron-btn"
              aria-label={isExpanded ? "Collapse" : "Expand"}
              onClick={(e) => {
                e.stopPropagation();
                onToggle(node.path);
              }}
            >
              <IconChevron expanded={isExpanded} />
            </button>
          ) : (
            <span className="chevron-spacer" />
          )}

          <span
            className={`folder-icon ${
              node.hasGit || node.nestedGitCount > 0
                ? "folder-icon-git"
                : "folder-icon-plain"
            }`}
          >
            <IconFolder isGit={node.hasGit} />
          </span>

          <span
            className={`folder-name ${
              node.hasGit || node.nestedGitCount > 0
                ? "folder-name-git"
                : "folder-name-plain"
            }`}
          >
            {node.name}
          </span>

          {node.hasGit && node.nestedGitCount > 0 && (
            <span className="nested-pill">
              +{node.nestedGitCount} nested
            </span>
          )}
        </div>

        <div className="folder-right">
          {node.hasGit && node.git?.lastCommitTs && (
            <span className="commit-age" title="Last commit">
              {formatCommitAge(node.git.lastCommitTs)}
            </span>
          )}
          {node.hasGit && node.git?.branch && (
            <button
              type="button"
              className="branch-pill branch-pill-btn"
              title="Click to switch local branch"
              onClick={(e) => onOpenBranchMenu(e, node)}
            >
              <IconBranch />
              <span>{node.git.branch}</span>
              <span className="branch-caret">▾</span>
            </button>
          )}
          <div className="badges-group">
            {renderStatusBadges(node, onOpenDetails)}
          </div>
        </div>
      </div>

      {hasChildren && isExpanded && (
        <div className="folder-children">
          {node.children.map((child) => (
            <FolderRow
              key={child.path}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              onToggle={onToggle}
              onOpenFolder={onOpenFolder}
              onContextMenu={onContextMenu}
              onOpenDetails={onOpenDetails}
              onOpenBranchMenu={onOpenBranchMenu}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function App() {
  const [rootPath, setRootPath] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [scanning, setScanning] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem("gitshelf_expanded");
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });
  const [sortMode, setSortMode] = useState<SortMode>(() => {
    try {
      const saved = localStorage.getItem("gitshelf_sort_mode") as SortMode | null;
      return saved && SORT_OPTIONS.some((o) => o.id === saved)
        ? saved
        : "git_first";
    } catch {
      return "git_first";
    }
  });
  const [recentBranches, setRecentBranches] = useState<
    Record<string, string[]>
  >(() => {
    try {
      const raw = localStorage.getItem("gitshelf_recent_branches");
      return raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    } catch {
      return {};
    }
  });
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [branchMenu, setBranchMenu] = useState<BranchMenuState | null>(null);
  const [detailsModal, setDetailsModal] = useState<DetailsModalState | null>(
    null
  );
  const [expandedDiff, setExpandedDiff] = useState<ExpandedDiffState | null>(
    null
  );
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const isScanningRef = useRef<boolean>(false);

  useEffect(() => {
    const blockContextMenu = (e: MouseEvent) => e.preventDefault();
    const closeMenus = () => {
      setContextMenu(null);
      setBranchMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setContextMenu(null);
        setBranchMenu(null);
        setDetailsModal(null);
        setUpdateInfo(null);
      }
    };
    document.addEventListener("contextmenu", blockContextMenu);
    window.addEventListener("click", closeMenus);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("contextmenu", blockContextMenu);
      window.removeEventListener("click", closeMenus);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 1800);
  }, []);

  const runScan = useCallback(
    async (targetPath: string, opts?: { silent?: boolean }) => {
      if (TEST_MODE) {
        setScanResult(TEST_SCAN_RESULT);
        return;
      }
      if (isScanningRef.current) return;
      isScanningRef.current = true;
      const silent = opts?.silent ?? false;
      if (!silent) {
        setScanning(true);
        setError(null);
      }
      try {
        const result = await invoke<ScanResult>("scan_root", {
          path: targetPath,
        });
        setScanResult(result);
      } catch (err) {
        if (!silent) {
          setError(typeof err === "string" ? err : String(err));
        }
      } finally {
        isScanningRef.current = false;
        if (!silent) {
          setScanning(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!rootPath) return;

    const refreshIfActive = () => {
      if (!document.hidden && document.hasFocus()) {
        void runScan(rootPath, { silent: true });
      }
    };

    const onFocus = () => {
      void runScan(rootPath, { silent: true });
    };

    const onVisibility = () => {
      if (!document.hidden) {
        void runScan(rootPath, { silent: true });
      }
    };

    const intervalId = window.setInterval(refreshIfActive, 5000);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [rootPath, runScan]);

  useEffect(() => {
    if (TEST_MODE) {
      setRootPath(TEST_ROOT_PATH);
      setScanResult(TEST_SCAN_RESULT);
      setLoading(false);
      return;
    }
    let active = true;
    (async () => {
      try {
        const current = await getVersion();
        if (!active) return;
        setAppVersion(current);

        const res = await fetch(
          "https://api.github.com/repos/yardeff/GitShelf/releases/latest",
          { headers: { Accept: "application/vnd.github+json" } }
        );
        if (!res.ok || !active) return;
        const data = (await res.json()) as {
          tag_name?: string;
          html_url?: string;
        };
        if (!data.tag_name || !data.html_url) return;
        const latest = data.tag_name.replace(/^v/i, "");
        if (compareSemver(latest, current) > 0) {
          setUpdateInfo({
            currentVersion: current,
            latestVersion: latest,
            url: data.html_url,
          });
        }
      } catch {
        // Ignore network/rate-limit errors silently
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (TEST_MODE) {
      setRootPath(TEST_ROOT_PATH);
      setScanResult(TEST_SCAN_RESULT);
      setLoading(false);
      return;
    }
    let active = true;
    (async () => {
      try {
        const saved = await invoke<string | null>("get_saved_root");
        if (!active) return;
        if (saved) {
          setRootPath(saved);
          await runScan(saved);
        }
      } catch (err) {
        if (active) {
          setError(typeof err === "string" ? err : String(err));
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [runScan]);

  const handlePickFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Select project folder",
      });
      if (!selected || typeof selected !== "string") {
        return;
      }
      await invoke("set_saved_root", { path: selected });
      setRootPath(selected);
      setExpanded({});
      await runScan(selected);
    } catch (err) {
      setError(typeof err === "string" ? err : String(err));
    }
  };

  const handleToggle = (path: string) => {
    setExpanded((prev) => {
      const next = { ...prev, [path]: !prev[path] };
      try {
        localStorage.setItem("gitshelf_expanded", JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleChangeSort = (mode: SortMode) => {
    setSortMode(mode);
    try {
      localStorage.setItem("gitshelf_sort_mode", mode);
    } catch {
      // Ignore storage errors
    }
  };

  const handleOpenFolder = useCallback(async (path: string) => {
    try {
      await invoke("open_in_explorer", { path });
    } catch (err) {
      setError(typeof err === "string" ? err : String(err));
    }
  }, []);

  const handleOpenTerminal = useCallback(async (path: string) => {
    try {
      await invoke("open_in_terminal", { path });
    } catch (err) {
      setError(typeof err === "string" ? err : String(err));
    }
  }, []);

  const handleCopyPath = useCallback(
    async (path: string) => {
      try {
        await navigator.clipboard.writeText(path);
        showToast("Path copied");
      } catch {
        setError("Failed to copy path");
      }
    },
    [showToast]
  );

  const handleOpenGitHub = useCallback(async (url: string) => {
    try {
      await openUrl(url);
    } catch (err) {
      setError(typeof err === "string" ? err : String(err));
    }
  }, []);

  const handleOpenBranchMenu = useCallback(
    async (e: React.MouseEvent, node: FolderNode) => {
      e.stopPropagation();
      setContextMenu(null);
      if (branchMenu && branchMenu.node.path === node.path) {
        setBranchMenu(null);
        return;
      }
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const menuWidth = 220;
      const menuHeight = 240;
      const x = Math.min(rect.left, window.innerWidth - menuWidth - 12);
      const y = Math.min(rect.bottom + 6, window.innerHeight - menuHeight - 12);

      setBranchMenu({
        x,
        y,
        node,
        branches: [],
        loading: true,
        switching: false,
      });

      if (TEST_MODE) {
        setBranchMenu((prev) =>
          prev && prev.node.path === node.path
            ? { ...prev, branches: TEST_BRANCHES, loading: false }
            : prev
        );
        return;
      }

      try {
        const list = await invoke<string[]>("list_branches", {
          path: node.path,
        });
        const current = node.git?.branch ?? "";
        const recents = recentBranches[node.path] ?? [];
        const sorted = [...list].sort((a, b) => {
          if (a === current) return -1;
          if (b === current) return 1;
          const ia = recents.indexOf(a);
          const ib = recents.indexOf(b);
          if (ia !== -1 && ib !== -1) return ia - ib;
          if (ia !== -1) return -1;
          if (ib !== -1) return 1;
          return a.localeCompare(b, undefined, { sensitivity: "base" });
        });
        setBranchMenu((prev) =>
          prev && prev.node.path === node.path
            ? { ...prev, branches: sorted, loading: false }
            : prev
        );
      } catch (err) {
        setBranchMenu(null);
        setError(typeof err === "string" ? err : String(err));
      }
    },
    [branchMenu, recentBranches]
  );

  const handleSwitchBranch = useCallback(
    async (node: FolderNode, targetBranch: string) => {
      if (node.git?.branch === targetBranch) {
        setBranchMenu(null);
        return;
      }
      if (TEST_MODE) {
        setScanResult((prev) =>
          prev
            ? {
                ...prev,
                nodes: updateNodeBranch(prev.nodes, node.path, targetBranch),
              }
            : prev
        );
        setBranchMenu(null);
        showToast(`Switched to ${targetBranch}`);
        return;
      }

      setBranchMenu((prev) => (prev ? { ...prev, switching: true } : null));
      try {
        await invoke("switch_branch", {
          path: node.path,
          branch: targetBranch,
        });
        setRecentBranches((prev) => {
          const prevList = prev[node.path] ?? [];
          const nextList = [
            targetBranch,
            ...prevList.filter((b) => b !== targetBranch),
          ].slice(0, 6);
          const next = { ...prev, [node.path]: nextList };
          try {
            localStorage.setItem(
              "gitshelf_recent_branches",
              JSON.stringify(next)
            );
          } catch {
            // Ignore storage errors
          }
          return next;
        });
        setBranchMenu(null);
        showToast(`Switched to ${targetBranch}`);
        if (rootPath) {
          void runScan(rootPath, { silent: true });
        }
      } catch (err) {
        setBranchMenu(null);
        setError(typeof err === "string" ? err : String(err));
      }
    },
    [rootPath, runScan, showToast]
  );

  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent, node: FolderNode) => {
      e.preventDefault();
      e.stopPropagation();
      setBranchMenu(null);
      const menuWidth = 230;
      const menuHeight = node.git?.remoteUrl ? 178 : 138;
      const x = Math.min(e.clientX, window.innerWidth - menuWidth - 12);
      const y = Math.min(e.clientY, window.innerHeight - menuHeight - 12);
      setContextMenu({ x, y, node });
    },
    []
  );

  const handleOpenDetails = useCallback(async (node: FolderNode) => {
    if (!node.git) return;
    setExpandedDiff(null);
    if (TEST_MODE) {
      setDetailsModal({
        node,
        loading: false,
        data: TEST_DETAILS,
        error: null,
      });
      return;
    }
    setDetailsModal({ node, loading: true, data: null, error: null });
    try {
      const data = await invoke<GitDetails>("get_git_details", {
        path: node.path,
        hasUpstream: node.git.hasUpstream,
      });
      setDetailsModal({ node, loading: false, data, error: null });
    } catch (err) {
      setDetailsModal({
        node,
        loading: false,
        data: null,
        error: typeof err === "string" ? err : String(err),
      });
    }
  }, []);

  const handleToggleCommitDiff = useCallback(
    async (repoPath: string, hash: string) => {
      const key = `commit:${hash}`;
      if (expandedDiff?.key === key) {
        setExpandedDiff(null);
        return;
      }
      if (TEST_MODE) {
        setExpandedDiff({
          key,
          loading: false,
          text: TEST_DIFF_SAMPLE,
          error: null,
        });
        return;
      }
      setExpandedDiff({ key, loading: true, text: null, error: null });
      try {
        const text = await invoke<string>("get_commit_diff", {
          path: repoPath,
          hash,
        });
        setExpandedDiff({ key, loading: false, text, error: null });
      } catch (err) {
        setExpandedDiff({
          key,
          loading: false,
          text: null,
          error: typeof err === "string" ? err : String(err),
        });
      }
    },
    [expandedDiff]
  );

  const handleToggleFileDiff = useCallback(
    async (repoPath: string, filePath: string, code: string) => {
      const key = `file:${filePath}`;
      if (expandedDiff?.key === key) {
        setExpandedDiff(null);
        return;
      }
      if (TEST_MODE) {
        setExpandedDiff({
          key,
          fileName: filePath,
          loading: false,
          text: TEST_DIFF_SAMPLE,
          error: null,
        });
        return;
      }
      setExpandedDiff({
        key,
        fileName: filePath,
        loading: true,
        text: null,
        error: null,
      });
      try {
        const text = await invoke<string>("get_file_diff", {
          path: repoPath,
          filePath,
          code,
        });
        setExpandedDiff({
          key,
          fileName: filePath,
          loading: false,
          text,
          error: null,
        });
      } catch (err) {
        setExpandedDiff({
          key,
          fileName: filePath,
          loading: false,
          text: null,
          error: typeof err === "string" ? err : String(err),
        });
      }
    },
    [expandedDiff]
  );

  const sortedNodes = useMemo(() => {
    if (!scanResult) return [];
    return sortNodes(scanResult.nodes, sortMode);
  }, [scanResult, sortMode]);

  if (loading) {
    return (
      <main className="app-shell centered">
        <div className="muted-text">Loading GitShelf...</div>
      </main>
    );
  }

  if (!rootPath) {
    return (
      <main className="app-shell centered">
        <div className="setup-card">
          <div className="setup-icon-wrap">
            <IconShelfLogo />
          </div>
          <div className="setup-logo">GitShelf</div>
          <h1 className="setup-title">Choose a project folder</h1>
          <p className="setup-desc">
            Inspects every folder inside: Git status, unpushed commits,
            uncommitted changes, and nested repositories.
          </p>
          {error && <div className="error-banner">{error}</div>}
          <button
            type="button"
            className="btn btn-primary btn-lg"
            onClick={handlePickFolder}
          >
            <IconFolderPick />
            <span>Select folder</span>
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-wrap">
            <span className="brand-icon">
              <IconShelfLogo />
            </span>
            <span className="brand">GitShelf</span>
            {appVersion && (
              <span className="version-pill">v{appVersion}</span>
            )}
          </div>
          <div
            className="root-path-pill"
            title={rootPath}
            onDoubleClick={() => handleOpenFolder(rootPath)}
          >
            {rootPath}
          </div>
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handlePickFolder}
            disabled={scanning}
          >
            <IconFolderPick />
            <span>Change folder</span>
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => runScan(rootPath)}
            disabled={scanning}
          >
            <IconRefresh spinning={scanning} />
            <span>{scanning ? "Scanning..." : "Refresh"}</span>
          </button>
        </div>
      </header>

      <section className="toolbar-row">
        <div className="sort-pills" role="group" aria-label="Sort">
          {SORT_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`sort-pill ${
                sortMode === opt.id ? "sort-pill-active" : ""
              }`}
              onClick={() => handleChangeSort(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </section>

      {error && <div className="error-banner">{error}</div>}

      <section
        className="tree-container"
        onScroll={() => {
          setContextMenu(null);
          setBranchMenu(null);
        }}
      >
        {scanning && !scanResult ? (
          <div className="empty-state">Scanning folders...</div>
        ) : scanResult && sortedNodes.length === 0 ? (
          <div className="empty-state">No subfolders found</div>
        ) : (
          sortedNodes.map((node) => (
            <FolderRow
              key={node.path}
              node={node}
              depth={0}
              expanded={expanded}
              onToggle={handleToggle}
              onOpenFolder={handleOpenFolder}
              onContextMenu={handleRowContextMenu}
              onOpenDetails={handleOpenDetails}
              onOpenBranchMenu={handleOpenBranchMenu}
            />
          ))
        )}
      </section>

      {branchMenu && (
        <div
          className="branch-menu"
          style={{ left: branchMenu.x, top: branchMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="branch-menu-head">Local branches</div>
          {branchMenu.loading ? (
            <div className="branch-menu-empty">Loading...</div>
          ) : branchMenu.branches.length === 0 ? (
            <div className="branch-menu-empty">No local branches</div>
          ) : (
            <div className="branch-menu-list">
              {branchMenu.branches.map((branch) => {
                const isCurrent = branch === branchMenu.node.git?.branch;
                return (
                  <button
                    key={branch}
                    type="button"
                    className={`branch-menu-item ${
                      isCurrent ? "branch-menu-item-active" : ""
                    }`}
                    disabled={branchMenu.switching}
                    onClick={() =>
                      handleSwitchBranch(branchMenu.node, branch)
                    }
                  >
                    <span className="branch-check">
                      {isCurrent ? "✓" : ""}
                    </span>
                    <span className="branch-menu-name">{branch}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {contextMenu && (
        <div
          className="context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="context-item"
            onClick={() => {
              const p = contextMenu.node.path;
              setContextMenu(null);
              handleOpenFolder(p);
            }}
          >
            <IconFolderPick />
            <span>Open in Explorer</span>
          </button>
          <button
            type="button"
            className="context-item"
            onClick={() => {
              const p = contextMenu.node.path;
              setContextMenu(null);
              handleOpenTerminal(p);
            }}
          >
            <IconTerminal />
            <span>Open in Terminal</span>
          </button>
          {contextMenu.node.git?.remoteUrl && (
            <button
              type="button"
              className="context-item"
              onClick={() => {
                const url = contextMenu.node.git!.remoteUrl!;
                setContextMenu(null);
                handleOpenGitHub(url);
              }}
            >
              <IconExternalLink />
              <span>Open on GitHub</span>
            </button>
          )}
          <div className="context-divider" />
          <button
            type="button"
            className="context-item"
            onClick={() => {
              const p = contextMenu.node.path;
              setContextMenu(null);
              handleCopyPath(p);
            }}
          >
            <IconCopy />
            <span>Copy path</span>
          </button>
        </div>
      )}

      {detailsModal && (
        <div
          className="modal-backdrop"
          onClick={() => setDetailsModal(null)}
        >
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div className="modal-title-wrap">
                <span className="modal-title">{detailsModal.node.name}</span>
                {detailsModal.node.git?.branch && (
                  <span className="branch-pill">
                    <IconBranch />
                    <span>{detailsModal.node.git.branch}</span>
                  </span>
                )}
              </div>
              <button
                type="button"
                className="modal-close"
                aria-label="Close"
                onClick={() => setDetailsModal(null)}
              >
                ✕
              </button>
            </div>

            <div className="modal-body">
              {detailsModal.loading ? (
                <div className="modal-empty">Loading details...</div>
              ) : detailsModal.error ? (
                <div className="error-banner">{detailsModal.error}</div>
              ) : (
                <>
                  {detailsModal.data && detailsModal.data.commits.length > 0 && (
                    <div className="detail-section">
                      <div className="detail-heading">
                        Unpushed commits ({detailsModal.data.commits.length})
                      </div>
                      <div className="detail-list">
                        {detailsModal.data.commits.map((c) => {
                          const key = `commit:${c.hash}`;
                          const isOpen = expandedDiff?.key === key;
                          return (
                            <div key={c.hash} className="detail-entry">
                              <button
                                type="button"
                                className={`detail-item detail-item-btn ${
                                  isOpen ? "detail-item-active" : ""
                                }`}
                                onClick={() =>
                                  handleToggleCommitDiff(
                                    detailsModal.node.path,
                                    c.hash
                                  )
                                }
                              >
                                <span className="commit-hash">{c.hash}</span>
                                <span className="detail-text">{c.message}</span>
                                <span className="detail-chevron">
                                  {isOpen ? "▾" : "▸"}
                                </span>
                              </button>
                              {isOpen && expandedDiff && (
                                <DiffBlock diff={expandedDiff} />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {detailsModal.data && detailsModal.data.files.length > 0 && (
                    <div className="detail-section">
                      <div className="detail-heading">
                        Uncommitted files ({detailsModal.data.files.length})
                      </div>
                      <div className="detail-list">
                        {detailsModal.data.files.map((f, idx) => {
                          const tag = fileCodeLabel(f.code);
                          const key = `file:${f.path}`;
                          const isOpen = expandedDiff?.key === key;
                          return (
                            <div
                              key={`${f.path}-${idx}`}
                              className="detail-entry"
                            >
                              <button
                                type="button"
                                className={`detail-item detail-item-btn ${
                                  isOpen ? "detail-item-active" : ""
                                }`}
                                onClick={() =>
                                  handleToggleFileDiff(
                                    detailsModal.node.path,
                                    f.path,
                                    f.code
                                  )
                                }
                              >
                                <span className={`file-tag ${tag.cls}`}>
                                  {tag.text}
                                </span>
                                <span className="detail-path">{f.path}</span>
                                <span className="detail-chevron">
                                  {isOpen ? "▾" : "▸"}
                                </span>
                              </button>
                              {isOpen && expandedDiff && (
                                <DiffBlock diff={expandedDiff} />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {detailsModal.data &&
                    detailsModal.data.commits.length === 0 &&
                    detailsModal.data.files.length === 0 && (
                      <div className="modal-empty">
                        No uncommitted files or unpushed commits
                      </div>
                    )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {updateInfo && (
        <div
          className="update-backdrop"
          onClick={() => setUpdateInfo(null)}
        >
          <div
            className="update-modal"
            role="dialog"
            aria-label="Update available"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="update-modal-icon">
              <IconExternalLink />
            </div>
            <h2 className="update-modal-title">Update available</h2>
            <div className="update-modal-version">
              <span>v{updateInfo.currentVersion}</span>
              <span className="update-arrow">→</span>
              <strong>v{updateInfo.latestVersion}</strong>
            </div>
            <p className="update-modal-desc">
              A new version of GitShelf is available on GitHub Releases.
            </p>
            <div className="update-modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setUpdateInfo(null)}
              >
                Later
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void openUrl(updateInfo.url);
                  setUpdateInfo(null);
                }}
              >
                <IconExternalLink />
                <span>Download</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </main>
  );
}

export default App;
