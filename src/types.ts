export type GitStatusKind =
  | "no_git"
  | "synced"
  | "unpushed"
  | "dirty"
  | "behind"
  | "local_only"
  | "empty_repo"
  | "error";

export interface GitInfo {
  branch: string | null;
  hasRemote: boolean;
  hasUpstream: boolean;
  ahead: number;
  behind: number;
  dirtyCount: number;
  status: GitStatusKind;
  error: string | null;
  remoteUrl: string | null;
  lastCommitTs: number | null;
}

export interface FolderNode {
  name: string;
  path: string;
  hasGit: boolean;
  git: GitInfo | null;
  children: FolderNode[];
  nestedGitCount: number;
}

export interface ScanSummary {
  totalTopFolders: number;
  gitRepos: number;
  noGitFolders: number;
  syncedRepos: number;
  unpushedRepos: number;
  dirtyRepos: number;
  localOnlyRepos: number;
  nestedGitRepos: number;
}

export interface ScanResult {
  rootPath: string;
  nodes: FolderNode[];
  summary: ScanSummary;
}

export interface GitFileItem {
  code: string;
  path: string;
}

export interface GitCommitItem {
  hash: string;
  message: string;
}

export interface GitDetails {
  files: GitFileItem[];
  commits: GitCommitItem[];
}
