import fs from "node:fs";
import path from "node:path";
import type { McpTransport } from "../types.js";

export function extractMcpTransport(entry: unknown): McpTransport | undefined {
  if (!entry || typeof entry !== "object") return undefined;
  const obj = entry as Record<string, unknown>;
  if (typeof obj.command === "string" && obj.command.trim()) {
    const args = Array.isArray(obj.args)
      ? obj.args.map((a) => String(a))
      : undefined;
    const rawEnv = obj.env;
    const env =
      rawEnv && typeof rawEnv === "object" && !Array.isArray(rawEnv)
        ? Object.fromEntries(
            Object.entries(rawEnv as Record<string, unknown>).map(([k, v]) => [
              k,
              String(v ?? ""),
            ])
          )
        : undefined;
    return {
      type: "stdio",
      command: obj.command.trim(),
      args,
      env,
    };
  }
  const url =
    (typeof obj.url === "string" && obj.url.trim()) ||
    (typeof obj.serverUrl === "string" && obj.serverUrl.trim()) ||
    undefined;
  if (url) {
    const rawHeaders = obj.headers ?? obj.http_headers;
    const headers =
      rawHeaders && typeof rawHeaders === "object" && !Array.isArray(rawHeaders)
        ? Object.fromEntries(
            Object.entries(rawHeaders as Record<string, unknown>).map(([k, v]) => [
              k,
              String(v ?? ""),
            ])
          )
        : undefined;
    return {
      type: "http",
      url,
      headers,
    };
  }
  return undefined;
}

/** True when \`child\` is \`parent\` itself or lives under it (not merely sharing a string prefix). */
export function isWithinPath(child: string | undefined, parent: string): boolean {
  if (!child) return false;
  const base = parent.length > 1 ? parent.replace(/[\\/]+$/, "") : parent;
  if (child === base) return true;
  return child.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
}

// Vision models bill an image at roughly 1.1-1.6K tokens regardless of its base64 size,
// so counting raw base64 characters would wildly overstate tool output volume.
export const IMAGE_TOKEN_ESTIMATE = 1600;
const IMAGE_CHAR_EQUIVALENT = Math.round(IMAGE_TOKEN_ESTIMATE * 3.8);

/** Character-equivalent size of a tool result, with image blocks counted at their token cost. */
export function measureToolOutputChars(content: unknown): number {
  if (content === null || content === undefined) return 0;
  if (typeof content === "string") return content.length;
  if (Array.isArray(content)) {
    let sum = 0;
    for (const item of content) sum += measureToolOutputChars(item);
    return sum;
  }
  if (typeof content === "object") {
    const obj = content as Record<string, unknown>;
    const type = typeof obj.type === "string" ? obj.type : "";
    if (type === "image" || type === "input_image" || type === "image_url") {
      return IMAGE_CHAR_EQUIVALENT;
    }
    if (typeof obj.text === "string" && (type === "text" || type === "input_text" || type === "output_text")) {
      return obj.text.length;
    }
    if (Array.isArray(obj.content)) return measureToolOutputChars(obj.content);
    return JSON.stringify(obj).length;
  }
  return String(content).length;
}

export function safeReadText(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

export function safeReadJson<T = Record<string, unknown>>(filePath: string): T | null {
  const raw = safeReadText(filePath);
  if (!raw || !raw.trim()) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function parseJsonl<T = Record<string, unknown>>(
  filePath: string,
  onLine: (obj: T) => void
): { parsedLines: number; errorLines: number } {
  let parsedLines = 0;
  let errorLines = 0;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return { parsedLines, errorLines };

    const fd = fs.openSync(filePath, "r");
    const CHUNK_SIZE = 1024 * 1024;
    const buf = Buffer.allocUnsafe(CHUNK_SIZE);
    let leftover = "";
    try {
      let bytesRead = 0;
      while ((bytesRead = fs.readSync(fd, buf, 0, CHUNK_SIZE, null)) > 0) {
        const chunk = leftover + buf.toString("utf8", 0, bytesRead);
        const lines = chunk.split("\n");
        leftover = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            onLine(JSON.parse(trimmed) as T);
            parsedLines++;
          } catch {
            errorLines++;
          }
        }
      }
      if (leftover.trim()) {
        try {
          onLine(JSON.parse(leftover.trim()) as T);
          parsedLines++;
        } catch {
          errorLines++;
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    errorLines++;
  }
  return { parsedLines, errorLines };
}

export function walkFiles(
  dir: string,
  predicate: (filePath: string, dirent: fs.Dirent) => boolean,
  maxDepth = 8
): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;

  function visit(current: string, depth: number): void {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath, depth + 1);
      } else if (entry.isFile() && predicate(fullPath, entry)) {
        out.push(fullPath);
      }
    }
  }

  visit(dir, 0);
  return out;
}

export function parseSkillFrontmatter(content: string): {
  name?: string;
  description?: string;
  body: string;
} {
  const trimmed = content.replace(/^\uFEFF/, "");
  if (!trimmed.startsWith("---")) {
    return { body: trimmed };
  }
  const match = trimmed.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { body: trimmed };
  }

  const yaml = match[1];
  const body = match[2] ?? "";
  const lines = yaml.split(/\r?\n/);

  let name: string | undefined;
  let description: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    let val = kv[2].trim();

    if (val === ">" || val === "|" || val === ">-" || val === "|-") {
      const blockLines: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
        i++;
        blockLines.push(lines[i].trim());
      }
      val = blockLines.join(val.startsWith("|") ? "\n" : " ").trim();
    } else if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }

    if (key === "name" && val) name = val;
    if (key === "description" && val) description = val;
  }

  return { name, description, body };
}

export function unquoteJsonString(val: unknown): string {
  if (typeof val !== "string") return val == null ? "" : String(val);
  let cur = val.trim();
  for (let i = 0; i < 2; i++) {
    if (cur.startsWith('"') && cur.endsWith('"')) {
      try {
        const parsed = JSON.parse(cur);
        if (typeof parsed === "string") {
          cur = parsed;
          continue;
        }
      } catch {
        return cur.slice(1, -1);
      }
    }
    break;
  }
  return cur;
}

export function normalizeTimestamp(ts: unknown): number {
  if (typeof ts === "number" && Number.isFinite(ts)) {
    return ts < 1e12 ? ts * 1000 : ts;
  }
  if (typeof ts === "string" && ts.trim()) {
    const num = Number(ts);
    if (Number.isFinite(num)) {
      return num < 1e12 ? num * 1000 : num;
    }
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function extractCommandPrefix(command: string): string | undefined {
  let trimmed = command.trim();
  if (!trimmed) return undefined;
  // Unwrap `zsh -lc "..."` or `bash -c "..."`
  const shellWrap = trimmed.match(/^(?:\/bin\/)?(?:zsh|bash|sh)\s+-[lc]+\s+(['"])([\s\S]+)\1$/);
  if (shellWrap) {
    trimmed = shellWrap[2].trim();
  }
  // Take first pipeline/chained command and drop env var prefixes
  const firstCmd = trimmed.split(/\s*(?:&&|\|\||;|\||\n)\s*/)[0] ?? "";
  const parts = firstCmd
    .trim()
    .split(/\s+/)
    .filter((p) => p && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(p));
  if (parts.length === 0) return undefined;
  const bin = path.basename(parts[0]);
  if (parts.length >= 2 && !parts[1].startsWith("-") && !parts[1].includes("/")) {
    return `${bin} ${parts[1]}`;
  }
  return bin;
}
