export type DiffCellType = "ctx" | "add" | "del" | "empty";

export interface SplitDiffRow {
  leftNum: number | null;
  leftText: string;
  leftType: DiffCellType;
  rightNum: number | null;
  rightText: string;
  rightType: DiffCellType;
}

export interface DiffHunk {
  header: string;
  rows: SplitDiffRow[];
}

export interface ParsedDiffFile {
  name: string;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

function flushChangeBuffers(
  delBuf: string[],
  addBuf: string[],
  oldLine: { v: number },
  newLine: { v: number },
  rows: SplitDiffRow[]
) {
  const count = Math.max(delBuf.length, addBuf.length);
  for (let i = 0; i < count; i++) {
    const hasDel = i < delBuf.length;
    const hasAdd = i < addBuf.length;
    rows.push({
      leftNum: hasDel ? oldLine.v++ : null,
      leftText: hasDel ? delBuf[i] : "",
      leftType: hasDel ? "del" : "empty",
      rightNum: hasAdd ? newLine.v++ : null,
      rightText: hasAdd ? addBuf[i] : "",
      rightType: hasAdd ? "add" : "empty",
    });
  }
  delBuf.length = 0;
  addBuf.length = 0;
}

export function parseUnifiedDiff(
  raw: string,
  fallbackFileName?: string
): ParsedDiffFile[] {
  const lines = raw.split("\n");
  const hasDiffHeaders = lines.some((l) => l.startsWith("diff --git "));

  // Handle untracked file formatted as "+line" without diff --git header
  if (!hasDiffHeaders) {
    if (
      raw.startsWith("[Binary") ||
      raw.startsWith("[No text")
    ) {
      return [];
    }
    const rows: SplitDiffRow[] = [];
    let num = 1;
    for (const line of lines) {
      if (line.startsWith("... (diff truncated")) continue;
      const text = line.startsWith("+") ? line.slice(1) : line;
      rows.push({
        leftNum: null,
        leftText: "",
        leftType: "empty",
        rightNum: num++,
        rightText: text,
        rightType: "add",
      });
    }
    return [
      {
        name: fallbackFileName ?? "New file",
        additions: rows.length,
        deletions: 0,
        hunks: [{ header: "", rows }],
      },
    ];
  }

  const files: ParsedDiffFile[] = [];
  let currentFile: ParsedDiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let delBuf: string[] = [];
  let addBuf: string[] = [];
  const oldLine = { v: 1 };
  const newLine = { v: 1 };

  const finalizeHunk = () => {
    if (currentHunk) {
      flushChangeBuffers(delBuf, addBuf, oldLine, newLine, currentHunk.rows);
      currentHunk = null;
    }
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      finalizeHunk();
      const match = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      const name = match ? match[2] : line.replace("diff --git ", "");
      currentFile = {
        name,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      files.push(currentFile);
      continue;
    }

    if (!currentFile) continue;

    if (
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode") ||
      line.startsWith("deleted file mode") ||
      line.startsWith("similarity index") ||
      line.startsWith("rename from") ||
      line.startsWith("rename to")
    ) {
      continue;
    }

    if (line.startsWith("@@ ")) {
      finalizeHunk();
      const hunkMatch = line.match(
        /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/
      );
      oldLine.v = hunkMatch ? parseInt(hunkMatch[1], 10) : 1;
      newLine.v = hunkMatch ? parseInt(hunkMatch[2], 10) : 1;
      currentHunk = {
        header: "",
        rows: [],
      };
      currentFile.hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) continue;

    if (line.startsWith("-")) {
      delBuf.push(line.slice(1));
      currentFile.deletions += 1;
    } else if (line.startsWith("+")) {
      addBuf.push(line.slice(1));
      currentFile.additions += 1;
    } else if (line.startsWith(" ")) {
      flushChangeBuffers(delBuf, addBuf, oldLine, newLine, currentHunk.rows);
      currentHunk.rows.push({
        leftNum: oldLine.v++,
        leftText: line.slice(1),
        leftType: "ctx",
        rightNum: newLine.v++,
        rightText: line.slice(1),
        rightType: "ctx",
      });
    }
  }

  finalizeHunk();
  return files;
}
