import { asList, type PaperclipApi } from './client.js';

interface RawLabel { id: string; name: string }

/**
 * Paperclip issues carry label ids, not names. Return the ids for `names` (case-insensitive), creating labels that do not exist yet.
 * Idempotent: a second call creates nothing. Order follows `names`; duplicates collapse.
 */
export async function ensureLabels(api: PaperclipApi, companyId: string, names: readonly string[]): Promise<string[]> {
  const wanted = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (wanted.length === 0) return [];
  const existing = asList<RawLabel>(await api.request('GET', `/companies/${companyId}/labels`), 'labels');
  const byName = new Map(existing.map((l) => [l.name.toLowerCase(), l.id]));
  const ids: string[] = [];
  for (const name of wanted) {
    let id = byName.get(name.toLowerCase());
    if (!id) {
      const created = await api.request<RawLabel>('POST', `/companies/${companyId}/labels`, { name, color: '#6b7280' });
      id = created.id;
      byName.set(name.toLowerCase(), id);
    }
    ids.push(id);
  }
  return ids;
}

/** Names of the labels on an issue payload returned by Paperclip (`labels: [{name}]`). */
export function labelNames(issue: { labels?: readonly { name: string }[] }): string[] {
  return (issue.labels ?? []).map((l) => l.name);
}
