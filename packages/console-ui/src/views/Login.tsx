import { useEffect, useState } from 'preact/hooks';
import { authPost } from '../api';
import { Button, Field, errText } from '../ui';

export function Login(p: { onDone: () => void }) {
  const [setup, setSetup] = useState(false);
  const [name, setName] = useState(''); const [pw, setPw] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { fetch('/studio-api/auth/state').then((r) => r.json()).then((s) => { if (s.user) p.onDone(); else setSetup(!!s.needsSetup); }).catch(() => {}); }, []);
  const go = async () => {
    setErr('');
    try { await authPost(setup ? 'setup' : 'login', { name: name.trim(), password: pw }); p.onDone(); } catch (e) { setErr(errText(e)); }
  };
  return (
    <div class="center">
      <form class="card login" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div class="brand">AI Studio</div>
        <h2>{setup ? 'Create the owner account' : 'Sign in'}</h2>
        <Field label="User name"><input value={name} onInput={(e) => setName(e.currentTarget.value)} autoFocus autoComplete="username" /></Field>
        <Field label="Password" hint="Leave empty for a local account (user name only).">
          <input type="password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} autoComplete={setup ? 'new-password' : 'current-password'} />
        </Field>
        {err && <p class="error">{err}</p>}
        <Button kind="primary" type="submit" onClick={go}>{setup ? 'Create and sign in' : 'Sign in'}</Button>
      </form>
    </div>
  );
}
