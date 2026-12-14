function stripComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "#" && !inSingle && !inDouble) {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitDottedPath(raw: string): string[] {
  const keys: string[] = [];
  let cur = "";
  let inQuote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && inQuote === '"') {
      escaped = true;
      continue;
    }
    if ((ch === '"' || ch === "'") && (!inQuote || inQuote === ch)) {
      inQuote = inQuote ? null : ch;
      continue;
    }
    if (ch === "." && !inQuote) {
      if (cur.trim()) keys.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) keys.push(cur.trim());
  return keys;
}

function parseValue(raw: string): unknown {
  const v = raw.trim();
  if (!v) return "";
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (
    (v.startsWith('"') && v.endsWith('"')) ||
    (v.startsWith("'") && v.endsWith("'"))
  ) {
    if (v.startsWith('"')) {
      try {
        return JSON.parse(v);
      } catch {
        return v.slice(1, -1);
      }
    }
    return v.slice(1, -1);
  }
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    const items: unknown[] = [];
    let cur = "";
    let inQuote: '"' | "'" | null = null;
    let escaped = false;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (escaped) {
        cur += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\" && inQuote === '"') {
        cur += ch;
        escaped = true;
        continue;
      }
      if ((ch === '"' || ch === "'") && (!inQuote || inQuote === ch)) {
        inQuote = inQuote ? null : ch;
        cur += ch;
        continue;
      }
      if (ch === "," && !inQuote) {
        if (cur.trim()) items.push(parseValue(cur));
        cur = "";
        continue;
      }
      cur += ch;
    }
    if (cur.trim()) items.push(parseValue(cur));
    return items;
  }
  return v;
}

export function parseToml(content: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let current: Record<string, unknown> = root;

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const clean = stripComment(lines[i]).trim();
    if (!clean) continue;

    if (clean.startsWith("[[") && clean.endsWith("]]")) {
      const pathParts = splitDottedPath(clean.slice(2, -2).trim());
      if (pathParts.length === 0) continue;
      let target: Record<string, unknown> = root;
      for (let j = 0; j < pathParts.length - 1; j++) {
        const key = pathParts[j];
        if (!target[key] || typeof target[key] !== "object") {
          target[key] = {};
        }
        target = target[key] as Record<string, unknown>;
      }
      const arrKey = pathParts[pathParts.length - 1];
      if (!Array.isArray(target[arrKey])) {
        target[arrKey] = [];
      }
      const entry: Record<string, unknown> = {};
      (target[arrKey] as unknown[]).push(entry);
      current = entry;
      continue;
    }

    if (clean.startsWith("[") && clean.endsWith("]")) {
      const pathParts = splitDottedPath(clean.slice(1, -1).trim());
      let target: Record<string, unknown> = root;
      for (const key of pathParts) {
        if (!target[key] || typeof target[key] !== "object" || Array.isArray(target[key])) {
          target[key] = {};
        }
        target = target[key] as Record<string, unknown>;
      }
      current = target;
      continue;
    }

    const eqIdx = clean.indexOf("=");
    if (eqIdx === -1) continue;
    const lhs = clean.slice(0, eqIdx).trim();
    let rhs = clean.slice(eqIdx + 1).trim();

    // Support simple multi-line arrays
    if (rhs.startsWith("[") && !rhs.endsWith("]")) {
      while (i + 1 < lines.length) {
        i++;
        const nextClean = stripComment(lines[i]).trim();
        rhs += " " + nextClean;
        if (nextClean.endsWith("]")) break;
      }
    }

    const keyParts = splitDottedPath(lhs);
    if (keyParts.length === 0) continue;
    let target = current;
    for (let j = 0; j < keyParts.length - 1; j++) {
      const k = keyParts[j];
      if (!target[k] || typeof target[k] !== "object") {
        target[k] = {};
      }
      target = target[k] as Record<string, unknown>;
    }
    target[keyParts[keyParts.length - 1]] = parseValue(rhs);
  }

  return root;
}
