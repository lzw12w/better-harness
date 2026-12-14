export function redactSensitiveText(text: string): string {
  if (!text) return "";
  return text
    .replace(/\b(sk-[A-Za-z0-9_-]{16,})\b/g, "sk-***REDACTED***")
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{16,})\b/g, "gh_***REDACTED***")
    .replace(/\b(Bearer\s+[A-Za-z0-9._-]{16,})\b/gi, "Bearer ***REDACTED***")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "<email>")
    .replace(/\b[0-9a-f]{32,64}\b/gi, "<hex-token>");
}
