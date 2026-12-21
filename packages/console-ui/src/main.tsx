import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { get, HttpError } from './api';
import type { AppInfo } from './types';
import { Toasts, errText } from './ui';
import { Login } from './views/Login';
import { Hub } from './views/Hub';
import { GameShell } from './views/GameShell';
import './styles.css';

function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [error, setError] = useState('');
  const load = () => get<AppInfo>('/app').then((i) => { setInfo(i); setNeedLogin(false); }).catch((e) => {
    if (e instanceof HttpError && e.status === 401) setNeedLogin(true); else setError(errText(e));
  });
  useEffect(() => { void load(); }, []);
  if (needLogin || location.pathname.startsWith('/studio/login')) return <Login onDone={() => { history.replaceState(null, '', '/studio/'); void load(); }} />;
  if (error) return <div class="center"><p class="muted">Console not reachable: {error}</p></div>;
  if (!info) return <div class="center"><p class="muted">Loading…</p></div>;
  document.title = info.game ? `${info.game.name} · AI Studio` : 'AI Studio';
  return info.mode === 'game' && info.game ? <GameShell info={info} /> : <Hub info={info} />;
}

render(<><App /><Toasts /></>, document.getElementById('app')!);
