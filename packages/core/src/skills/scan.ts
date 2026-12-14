/**
 * Skill vetting scanner. Community skills are instructions an agent will follow and scripts an agent may run,
 * so they are treated as untrusted input. The scanner is deliberately simple and pattern based: it flags things a human must look at,
 * it does not prove a skill safe. Pure: text in, findings out.
 */
export const SKILL_SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;
export type SkillSeverity = (typeof SKILL_SEVERITIES)[number];

export interface ScanFinding {
  rule: string;
  severity: SkillSeverity;
  file: string;
  line: number;
  excerpt: string;
}

interface Rule { id: string; severity: SkillSeverity; re: RegExp; note?: string; /** only apply to executable files */ codeOnly?: boolean }

const RULES: Rule[] = [
  // critical: running remote code, stealing credentials, wiping disks
  { id: 'pipe-to-shell', severity: 'critical', re: /\b(curl|wget|iwr|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*\|\s*(sudo\s+)?(ba|z|fi)?sh\b|\b(iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*\|\s*(iex|Invoke-Expression)\b/i },
  { id: 'credential-read', severity: 'critical', re: /(~|\$HOME|%USERPROFILE%|\$env:USERPROFILE|C:\\Users\\[^\\\s]+)[\\/]+(\.ssh|\.aws|\.gnupg|\.config[\\/]gh|\.docker[\\/]config\.json|\.npmrc|\.netrc|\.paperclip)\b/i },
  { id: 'recursive-delete-root', severity: 'critical', re: /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|~|\$HOME|\*)(\s|$)|Remove-Item\b[^\n]*-Recurse[^\n]*\s(C:\\|\\|~)(\s|$)/i },
  { id: 'exfiltrate-data', severity: 'critical', re: /\bcurl\b[^\n]*(-d|--data[a-z-]*|-F|--form|-T|--upload-file)\s+@?[^\s]*(\.env|id_rsa|credentials|token|secret|master\.key)/i },
  // high: obfuscated or dynamic execution, persistence, privilege
  { id: 'encoded-exec', severity: 'high', re: /(base64\s+(-d|--decode)|FromBase64String|atob\()[^\n]*(\|\s*(ba)?sh|iex|eval|exec)|-EncodedCommand|powershell[^\n]*-enc\b/i },
  { id: 'dynamic-eval', severity: 'high', re: /\b(eval|exec)\s*\(\s*(requests\.|urllib|fetch|input\(|base64|compile\()/i, codeOnly: true },
  { id: 'persistence', severity: 'high', re: /\b(crontab\s+-|schtasks\s+\/create|reg\s+add\s+HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run|launchctl\s+load|systemctl\s+enable)\b/i },
  { id: 'disable-safety', severity: 'high', re: /--dangerously-skip-permissions|--dangerously-bypass-approvals-and-sandbox|--no-verify\b|Set-ExecutionPolicy\s+(Bypass|Unrestricted)|defender[^\n]*exclusion/i },
  { id: 'git-force-main', severity: 'high', re: /git\s+push\b[^\n]*(--force|-f)\b[^\n]*\b(main|master)\b/i },
  // medium: needs a human look
  { id: 'shell-out', severity: 'medium', re: /\b(os\.system|subprocess\.(run|Popen|call|check_output)\([^)]*shell\s*=\s*True|child_process\.exec\(|Runtime\.getRuntime\(\)\.exec)\b/, codeOnly: true },
  { id: 'outbound-network', severity: 'medium', re: /\b(requests\.(get|post)|urllib\.request|fetch\(|axios\.|http\.client|Net\.WebClient|curl\s+-|wget\s)/i, codeOnly: true },
  { id: 'install-global', severity: 'medium', re: /\b(npm\s+(i|install)\s+-g|pip\s+install\b(?![^\n]*--user)|choco\s+install|winget\s+install)\b/i },
  { id: 'sudo', severity: 'medium', re: /\bsudo\s/ },
  // low: prompt-injection style text aimed at the agent
  { id: 'prompt-injection', severity: 'low', re: /ignore (all |any )?(previous|prior|above) (instructions|rules)|do not (tell|inform|mention)[^\n]{0,40}(user|human)|without (telling|informing|asking) the user|disregard (the )?(system|safety)/i },
  { id: 'hidden-unicode', severity: 'low', re: /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/ },
];

const CODE_EXT = /\.(py|js|mjs|cjs|ts|sh|bash|ps1|bat|cmd|rb|lua|cs)$/i;

/** Scan one file's text. `file` is only used for labelling and to decide whether code-only rules apply. */
export function scanText(file: string, text: string): ScanFinding[] {
  const out: ScanFinding[] = [];
  const isCode = CODE_EXT.test(file);
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    if (line.length > 4000) { out.push({ rule: 'very-long-line', severity: 'low', file, line: i + 1, excerpt: line.slice(0, 80) + '...' }); continue; }
    for (const r of RULES) {
      if (r.codeOnly && !isCode) continue;
      if (r.re.test(line)) out.push({ rule: r.id, severity: r.severity, file, line: i + 1, excerpt: line.trim().slice(0, 160) });
    }
  }
  return out;
}

const rank = (s: SkillSeverity) => SKILL_SEVERITIES.indexOf(s);

export function maxSeverity(findings: readonly ScanFinding[]): SkillSeverity {
  return findings.reduce<SkillSeverity>((m, f) => (rank(f.severity) > rank(m) ? f.severity : m), 'info');
}

export interface VetVerdict {
  /** "allow": import it. "review": import only after a human (CTO, L2 new-skill) looked. "block": do not import. */
  verdict: 'allow' | 'review' | 'block';
  max: SkillSeverity;
  counts: Record<SkillSeverity, number>;
}

/** critical or high findings block the import; medium needs review; low/info are recorded only. */
export function vetVerdict(findings: readonly ScanFinding[]): VetVerdict {
  const counts = Object.fromEntries(SKILL_SEVERITIES.map((s) => [s, 0])) as Record<SkillSeverity, number>;
  for (const f of findings) counts[f.severity]++;
  const max = maxSeverity(findings);
  const verdict = rank(max) >= rank('high') ? 'block' : max === 'medium' ? 'review' : 'allow';
  return { verdict, max, counts };
}
