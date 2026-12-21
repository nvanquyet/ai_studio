import type { ComponentChildren } from 'preact';
import { authPost } from '../api';
import type { Me } from '../types';

export function Header(p: { me: Me | null; title: ComponentChildren; sub?: ComponentChildren; right?: ComponentChildren }) {
  return (
    <header class="topbar">
      <div><div class="brand">AI Studio</div><h1>{p.title}</h1>{p.sub && <p class="muted small">{p.sub}</p>}</div>
      <div class="row">{p.right}{p.me && <span class="muted small">{p.me.name}</span>}
        {p.me && <button class="btn btn-ghost" onClick={() => authPost('logout').finally(() => location.replace('/studio/login'))}>Sign out</button>}</div>
    </header>
  );
}
