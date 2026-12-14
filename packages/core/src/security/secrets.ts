/**
 * Secret scanner for diffs and files. Used by the Security check before a merge and as a fallback when gitleaks is not installed.
 * Pattern based plus an entropy check on assignments to secret-looking names. It reports where, never the secret itself.
 * Pure: text in, findings out.
 */
export interface SecretFinding {
  rule: string;
  file: string;
  line: number;
  /** The line with the secret replaced by `[REDACTED]`. Safe to log. */
  redacted: string;
}

interface Pattern { id: string; re: RegExp }

const PATTERNS: Pattern[] = [
  { id: 'private-key-block', re: /-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----/ },
  { id: 'aws-access-key-id', re: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
  { id: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { id: 'openai-key', re: /\bsk-(proj-)?[A-Za-z0-9_-]{32,}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { id: 'url-credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{6,}@[^\s/]+/i },
];

/** name = value where the name suggests a secret and the value looks random (not a placeholder, not a reference). */
const ASSIGN = /\b([A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|api[_-]?key|private[_-]?key|credential|auth)[A-Za-z0-9_.-]*)["']?\s*[:=]\s*["']?([^\s"'`,;]{12,})["']?/i;
const PLACEHOLDER = /^(<.*>|\$\{?.*\}?|%.*%|\{\{.*\}\}|process\.env\..*|env\(.*|x{4,}|\*{4,}|your[-_ ].*|changeme|example.*|placeholder.*|redacted|null|none|true|false)$/i;

function entropy(s: string): number {
  const freq = new Map<string, number>();
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) { const p = n / s.length; h -= p * Math.log2(p); }
  return h;
}

/** Heuristic "looks like random key material": long enough, contains a digit (plain identifiers do not), mixed classes, entropy over 3.2 bits per char. */
export function looksRandom(v: string): boolean {
  if (v.length < 16 || !/[0-9]/.test(v)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(v)).length;
  return classes >= 2 && entropy(v) >= 3.2;
}

export function scanSecrets(file: string, text: string): SecretFinding[] {
  const out: SecretFinding[] = [];
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    if (line.length > 5000) continue;
    for (const p of PATTERNS) {
      const m = p.re.exec(line);
      if (m) out.push({ rule: p.id, file, line: i + 1, redacted: line.replace(m[0], '[REDACTED]').trim().slice(0, 160) });
    }
    const a = ASSIGN.exec(line);
    if (a && !PLACEHOLDER.test(a[2]!) && looksRandom(a[2]!) && !out.some((f) => f.line === i + 1 && f.file === file)) {
      out.push({ rule: 'secret-assignment', file, line: i + 1, redacted: line.replace(a[2]!, '[REDACTED]').trim().slice(0, 160) });
    }
  }
  return out;
}

/** Added lines of a unified diff, with the new-file path and line number. Lets the scanner look only at what a task adds. */
export function addedLinesOfDiff(diff: string): { file: string; line: number; text: string }[] {
  const out: { file: string; line: number; text: string }[] = [];
  let file = ''; let line = 0;
  for (const l of diff.split(/\r?\n/)) {
    if (l.startsWith('+++ ')) { file = l.slice(4).replace(/^b\//, ''); continue; }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (h) { line = Number(h[1]); continue; }
    if (l.startsWith('+') && !l.startsWith('+++')) { out.push({ file, line, text: l.slice(1) }); line++; }
    else if (!l.startsWith('-')) line++;
  }
  return out;
}

/** Scan a unified diff: only added lines are inspected. */
export function scanDiff(diff: string): SecretFinding[] {
  const byFile = new Map<string, { line: number; text: string }[]>();
  for (const a of addedLinesOfDiff(diff)) { if (!byFile.has(a.file)) byFile.set(a.file, []); byFile.get(a.file)!.push({ line: a.line, text: a.text }); }
  const out: SecretFinding[] = [];
  for (const [file, ls] of byFile) {
    for (const l of ls) for (const f of scanSecrets(file, l.text)) out.push({ ...f, line: l.line });
  }
  return out;
}
