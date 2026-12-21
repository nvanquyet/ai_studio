import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type Role = 'owner' | 'viewer';
interface UserRow { name: string; role: Role; salt: string; hash: string; createdAt: string }
export interface PublicUser { name: string; role: Role; createdAt: string }

const NAME = /^[A-Za-z0-9._-]{2,32}$/;
const hashOf = (pw: string, salt: string) => scryptSync(pw, salt, 32).toString('hex');

/**
 * Console users: a small file (data/users.json) of salted scrypt hashes, plus in-memory sessions behind an HttpOnly cookie.
 * The first user is created on first visit and is the owner; only owners add users. Ready for a hosted install: the same
 * interface can later sit on a database.
 */
export function createAuth(dataDir: string, now: () => number = Date.now) {
  const file = path.join(dataDir, 'users.json');
  const sessions = new Map<string, { name: string; exp: number }>();
  const fails = new Map<string, { n: number; until: number }>();
  const load = (): UserRow[] => { try { return JSON.parse(readFileSync(file, 'utf8')).users ?? []; } catch { return []; } };
  const save = (users: UserRow[]) => { mkdirSync(dataDir, { recursive: true }); writeFileSync(file, JSON.stringify({ users }, null, 2)); };
  const pub = (u: UserRow): PublicUser => ({ name: u.name, role: u.role, createdAt: u.createdAt });
  // An empty password makes a local account: sign-in by user name only. The console binds to 127.0.0.1, so only this PC reaches it.
  const checkPw = (pw: string) => { if (typeof pw !== 'string' || (pw.length > 0 && pw.length < 8) || pw.length > 200) throw new Error('Password: leave it empty (local account, user name only) or use 8 to 200 characters.'); };

  function add(name: string, password: string, role: Role): PublicUser {
    if (!NAME.test(name)) throw new Error('User name: 2-32 letters, digits, dot, dash or underscore.');
    checkPw(password);
    const users = load();
    if (users.some((u) => u.name.toLowerCase() === name.toLowerCase())) throw new Error('That user already exists.');
    const salt = randomBytes(16).toString('hex');
    const row: UserRow = { name, role, salt, hash: password ? hashOf(password, salt) : '', createdAt: new Date(now()).toISOString() };
    save([...users, row]); return pub(row);
  }
  return {
    needsSetup: () => !existsSync(file) || load().length === 0,
    /** first run only: creates the owner and signs in */
    setup(name: string, password: string) { if (load().length > 0) throw new Error('Already set up.'); const u = add(name, password, 'owner'); return { user: u, sid: this.session(u.name) }; },
    login(name: string, password: string, ip: string): { user: PublicUser; sid: string } | null {
      const f = fails.get(ip); if (f && f.until > now()) throw new Error('Too many attempts. Wait a minute.');
      const u = load().find((x) => x.name.toLowerCase() === String(name).toLowerCase());
      const ok = u && typeof password === 'string' && (u.hash === '' ? password === '' : password !== '') && (u.hash === '' || (() => { const a = Buffer.from(hashOf(password, u.salt), 'hex'), b = Buffer.from(u.hash, 'hex'); return a.length === b.length && timingSafeEqual(a, b); })());
      if (!ok) { const n = (f?.n ?? 0) + 1; fails.set(ip, { n, until: n >= 5 ? now() + 60_000 : 0 }); return null; }
      fails.delete(ip); return { user: pub(u!), sid: this.session(u!.name) };
    },
    session(name: string) { const sid = randomBytes(32).toString('hex'); sessions.set(sid, { name, exp: now() + 12 * 3600_000 }); return sid; },
    who(sid: string | undefined): PublicUser | null {
      if (!sid) return null; const s = sessions.get(sid); if (!s) return null;
      if (s.exp < now()) { sessions.delete(sid); return null; }
      const u = load().find((x) => x.name === s.name); return u ? pub(u) : null;
    },
    logout(sid: string | undefined) { if (sid) sessions.delete(sid); },
    list: () => load().map(pub),
    add,
    remove(name: string) {
      const users = load(); const t = users.find((u) => u.name === name); if (!t) throw new Error('No such user.');
      if (t.role === 'owner' && users.filter((u) => u.role === 'owner').length === 1) throw new Error('Cannot remove the last owner.');
      save(users.filter((u) => u.name !== name)); for (const [k, s] of sessions) if (s.name === name) sessions.delete(k);
    },
  };
}
export type Auth = ReturnType<typeof createAuth>;
