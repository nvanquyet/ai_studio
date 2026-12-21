const $ = (s) => document.querySelector(s); let setup = false;
fetch('/studio-api/auth/state').then((r) => r.json()).then((s) => {
  if (s.user) return location.replace('/studio/legacy/');
  setup = s.needsSetup;
  if (setup) { $('#title').textContent = 'Create the owner account'; $('#hint').textContent = 'First start: this account manages the studio and can add other users.'; $('#go').textContent = 'Create account and sign in'; $('#l2').hidden = false; $('#pw2').hidden = false; $('#pw').autocomplete = 'new-password'; }
  else $('#hint').textContent = 'Sign in with your studio account.';
});
$('#f').addEventListener('submit', async (e) => {
  e.preventDefault(); $('#err').hidden = true;
  if (setup && $('#pw').value !== $('#pw2').value) { $('#err').textContent = 'The two passwords differ.'; $('#err').hidden = false; return; }
  const r = await fetch('/studio-api/auth/' + (setup ? 'setup' : 'login'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: $('#name').value, password: $('#pw').value }) });
  const j = await r.json().catch(() => ({}));
  if (r.ok) location.replace('/studio/legacy/'); else { $('#err').textContent = j.error || 'Failed'; $('#err').hidden = false; }
});
