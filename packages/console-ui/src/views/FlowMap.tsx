import { cx } from '../ui';

/** How a game moves, start to end. `at` = the stage the game is in now; `stop` = why it is not moving (shown on that stage). */
export const STAGES = [
  { id: 'create', label: 'Create game', hint: 'ROOT tree, Project repo, docs, skills' },
  { id: 'unity', label: 'Unity project', hint: 'made headless by the editor, packages imported' },
  { id: 'input', label: 'Brief & GDD', hint: 'every required section present' },
  { id: 'check', label: 'Check', hint: 'editor, logins, git, input: Start unlocks' },
  { id: 'plan', label: 'CTO plans', hint: 'current phase in detail, from the GDD' },
  { id: 'work', label: 'Agents work', hint: 'one worktree per card' },
  { id: 'qa', label: 'QA tests', hint: 'EditMode/PlayMode, headless' },
  { id: 'review', label: 'Review', hint: 'independent reviewer; FAIL twice parks' },
  { id: 'merge', label: 'Merge', hint: 'CTO decides L2; never pushes' },
  { id: 'milestone', label: 'Milestone', hint: 'playthrough + screenshots, next phase' },
] as const;
export type StageId = typeof STAGES[number]['id'];

export function FlowMap(p: { at: StageId; stop?: string | null; compact?: boolean }) {
  const i = STAGES.findIndex((s) => s.id === p.at);
  return (
    <ol class={cx('flowmap', p.compact && 'flowmap-compact')}>
      {STAGES.map((s, k) => (
        <li class={cx(k < i && 'done', k === i && (p.stop ? 'stop' : 'now'))} title={s.hint}>
          <b>{s.label}</b>{!p.compact && <small>{k === i && p.stop ? p.stop : s.hint}</small>}
        </li>))}
    </ol>
  );
}

/** Where a game is, from the setup steps and the flow state. */
export function stageOf(x: { setup: { id: string; status: string }[]; running: boolean; started: boolean; busy?: string | null; nodes?: number; checked?: boolean }): StageId {
  const todo = x.setup.find((s) => s.status !== 'done' && s.id !== 'mcp' && s.id !== 'check');
  if (todo?.id === 'layout') return 'create';
  if (todo?.id === 'unity') return 'unity';
  if (todo?.id === 'input') return 'input';
  if (!x.started && !x.running) return 'check';
  if (!x.nodes) return 'plan';
  if (/review/i.test(x.busy ?? '')) return 'review';
  if (/qa|test/i.test(x.busy ?? '')) return 'qa';
  return 'work';
}
