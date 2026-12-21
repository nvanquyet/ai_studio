import { useEffect, useState } from 'preact/hooks';
import { authPost, stream } from '../api';
import type { AppInfo, Snapshot } from '../types';
import { cx } from '../ui';
import { Setup } from './Setup';
import { Production } from './Production';
import { Tasks } from './Tasks';
import { Team } from './Team';
import { Reports } from './Reports';
import { Overview } from './Overview';
import { Planning } from './Planning';
import { Agents } from './Agents';
import { Progress } from './Progress';

const PAGES = [
  { id: 'overview', label: 'Overview', hint: 'Live studio floor 2D / 2.5D / 3D' },
  { id: 'setup', label: 'Setup', hint: 'Unity, packages, Brief & GDD, Check' },
  { id: 'production', label: 'Production', hint: 'Start / Pause, CTO, blockers' },
  { id: 'planning', label: 'Planning', hint: 'Phases and dependencies' },
  { id: 'agents', label: 'Agents', hint: 'Departments, history, next work' },
  { id: 'progress', label: 'Progress', hint: 'Phases, departments, speed, ETA' },
  { id: 'tasks', label: 'Tasks', hint: 'Cards, checks, diff, review' },
  { id: 'team', label: 'Team & accounts', hint: 'Models, sign-in, API keys, quota' },
  { id: 'reports', label: 'Reports', hint: 'History of every step' },
] as const;
type Page = typeof PAGES[number]['id'];
const pageOf = (): Page => { const h = location.hash.replace('#/', '').split('/')[0] as Page; return PAGES.some((p) => p.id === h) ? h : 'overview'; };

/** The console of one game: everything on the left is about this game only. */
export function GameShell({ info }: { info: AppInfo }) {
  const game = info.game!;
  const [page, setPage] = useState<Page>(pageOf());
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [live, setLive] = useState(false);
  useEffect(() => { const on = () => setPage(pageOf()); window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on); }, []);
  useEffect(() => stream<Snapshot>(game.id, setSnap, setLive), [game.id]);
  const flow = snap?.flow ?? null;
  const state = !flow ? 'loading' : flow.finished ? 'finished' : flow.autoPaused ? 'auto-paused' : flow.running ? 'running' : 'paused';
  return (
    <div class="shell">
      <aside class="side">
        <div class="brand">AI Studio</div>
        <div class="game">
          <b>{game.name}</b>
          <span class={cx('state', 'state-' + state)}>{state}{flow && flow.phase > 0 ? ` · phase ${flow.phase}/5` : ''}</span>
          <small class="mono muted" title={game.root ?? ''}>{game.root}</small>
        </div>
        <nav>{PAGES.map((p) => (
          <a href={'#/' + p.id} class={cx(page === p.id && 'on')}><span>{p.label}</span><small>{p.hint}</small></a>))}</nav>
        <div class="side-foot">
          <span class={cx('dot', live && 'dot-on')} title={live ? 'live' : 'reconnecting'} /> <span class="small muted">:{info.port}</span>
          <a class="small" href={info.hubUrl} target="_blank">All games</a>
          {info.me && <button class="link small" onClick={() => authPost('logout').finally(() => location.replace('/studio/login'))}>Sign out {info.me.name}</button>}
        </div>
      </aside>
      <main class="content">
        {page === 'overview' && <Overview info={info} snap={snap} />}
        {page === 'setup' && <Setup info={info} flow={flow} />}
        {page === 'planning' && <Planning info={info} flow={flow} />}
        {page === 'agents' && <Agents info={info} snap={snap} />}
        {page === 'progress' && <Progress info={info} snap={snap} />}
        {page === 'production' && <Production info={info} flow={flow} />}
        {page === 'tasks' && <Tasks info={info} flow={flow} />}
        {page === 'team' && <Team info={info} snap={snap} />}
        {page === 'reports' && <Reports info={info} />}
      </main>
    </div>
  );
}
