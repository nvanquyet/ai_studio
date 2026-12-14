import { describe, expect, it } from 'vitest';
import { canonical, decrypt, encrypt, extendChain, looksRandom, scanDiff, scanSecrets, VaultError, verifyChain } from '../src/index.js';

// Fake secrets are assembled at runtime so no realistic secret literal sits in the repo.
const fake = {
  aws: 'AKIA' + 'ABCDEFGHIJKLMNOP',
  gh: 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8',
  anthropic: 'sk-ant-' + 'api03-Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1',
  openai: 'sk-proj-' + 'Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0LmNb',
  google: 'AIza' + 'SyA1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q',
  pem: '-----BEGIN ' + 'RSA PRIVATE KEY-----',
  rand: 'Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0',
};
const rules = (text: string) => scanSecrets('f.txt', text).map((f) => f.rule);

describe('scanSecrets', () => {
  it('detects well-known token formats', () => {
    expect(rules(`key=${fake.aws}`)).toContain('aws-access-key-id');
    expect(rules(`token ${fake.gh}`)).toContain('github-token');
    expect(rules(`k: ${fake.anthropic}`)).toContain('anthropic-key');
    expect(rules(`k: ${fake.openai}`)).toContain('openai-key');
    expect(rules(`k: ${fake.google}`)).toContain('google-api-key');
    expect(rules(fake.pem)).toContain('private-key-block');
  });
  it('detects credentials in URLs and JWTs', () => {
    expect(rules('db = postgres://admin:hunter2hunter2@db.example.com/app')).toContain('url-credentials');
    const jwt = 'eyJ' + 'hbGciOiJIUzI1NiJ9' + '.eyJ' + 'zdWIiOiIxMjM0NTY3ODkwIn0' + '.' + 'SflKxwRJSMeKKF2QT4fwpMeJf36';
    expect(rules(`Authorization: Bearer ${jwt}`)).toContain('jwt');
  });
  it('detects a random value assigned to a secret-looking name', () => {
    expect(rules(`API_KEY = "${fake.rand}"`)).toContain('secret-assignment');
    expect(rules(`  "client_secret": "${fake.rand}",`)).toContain('secret-assignment');
  });
  it('ignores placeholders, references and ordinary words', () => {
    for (const l of ['API_KEY=<your key here>', 'TOKEN=${TOKEN}', 'password: changeme', 'secret = process.env.SECRET_VALUE_X', 'apiKey: "example-key-value"', 'auth = false', 'const tokenizer = createTokenizerForText']) {
      expect(rules(l), l).toEqual([]);
    }
  });
  it('never returns the secret in the report', () => {
    const f = scanSecrets('f.txt', `x = ${fake.gh}`)[0]!;
    expect(f.redacted).toContain('[REDACTED]');
    expect(f.redacted).not.toContain(fake.gh);
  });
  it('looksRandom separates keys from words', () => {
    expect(looksRandom(fake.rand)).toBe(true);
    expect(looksRandom('aaaaaaaaaaaaaaaaaaaa')).toBe(false);
    expect(looksRandom('this-is-a-readable-name')).toBe(false);
  });
});

describe('scanDiff', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,2 +10,3 @@',
    ' context line', `-const old = "${fake.gh}"`, `+const key = "${fake.gh}"`, '+const ok = 1',
  ].join('\n');
  it('only looks at added lines and reports the new line number', () => {
    const f = scanDiff(diff);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ file: 'src/a.ts', line: 11, rule: 'github-token' });
  });
  it('a secret that is only removed is not reported', () => {
    expect(scanDiff(['+++ b/x', '@@ -1 +1 @@', `-k=${fake.gh}`, '+k=${KEY}'].join('\n'))).toEqual([]);
  });
});

describe('vault', () => {
  const pass = 'correct horse battery staple';
  it('round-trips binary data', () => {
    const data = Buffer.from([0, 1, 2, 255, 254, 10, 13]);
    expect(decrypt(encrypt(data, pass), pass).equals(data)).toBe(true);
  });
  it('is not deterministic (fresh salt and iv each time) and hides the plaintext', () => {
    const a = encrypt(Buffer.from('hello world hello world'), pass);
    expect(a.equals(encrypt(Buffer.from('hello world hello world'), pass))).toBe(false);
    expect(a.includes(Buffer.from('hello world'))).toBe(false);
  });
  it('fails on a wrong passphrase or a flipped byte', () => {
    const blob = encrypt(Buffer.from('secret'), pass);
    expect(() => decrypt(blob, 'another passphrase!!')).toThrow(VaultError);
    const bad = Buffer.from(blob); bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
    expect(() => decrypt(bad, pass)).toThrow(/modified/);
  });
  it('rejects non-vault input and short passphrases', () => {
    expect(() => decrypt(Buffer.from('nope'), pass)).toThrow(/not an AI Studio/);
    expect(() => encrypt(Buffer.from('x'), 'short')).toThrow(/at least/);
  });
});

describe('hash chain', () => {
  const events = [1, 2, 3, 4].map((n) => ({ at: `2026-12-14T0${n}:00:00Z`, event: { n, who: 'a' } }));
  it('verifies an untouched chain', () => {
    expect(verifyChain(extendChain(events))).toEqual({ ok: true, entries: 4 });
  });
  it('detects an edited entry, a removed entry and a reordered pair', () => {
    const chain = extendChain(events);
    const edited = chain.map((e) => (e.seq === 2 ? { ...e, event: { n: 99, who: 'a' } } : e));
    expect(verifyChain(edited)).toMatchObject({ ok: false, brokenAt: 2, reason: expect.stringMatching(/does not match/) });
    expect(verifyChain([chain[0]!, chain[2]!, chain[3]!])).toMatchObject({ ok: false, brokenAt: 3 });
    expect(verifyChain([chain[1]!, chain[0]!, chain[2]!]).ok).toBe(false);
  });
  it('a recomputed forgery of one entry still breaks the link to the next', () => {
    const chain = extendChain(events);
    const forged = extendChain([{ at: events[1]!.at, event: { n: 99 } }], chain[0]!)[0]!;
    expect(verifyChain([chain[0]!, forged, chain[2]!, chain[3]!])).toMatchObject({ ok: false, brokenAt: 3, reason: expect.stringMatching(/link/) });
  });
  it('extends an existing chain and verifies a later segment from its anchor', () => {
    const first = extendChain(events.slice(0, 2));
    const more = extendChain(events.slice(2), first[1]);
    expect(verifyChain([...first, ...more]).ok).toBe(true);
    expect(verifyChain(more, { seq: 2, hash: first[1]!.hash }).ok).toBe(true);
    expect(verifyChain(more, { seq: 2, hash: 'f'.repeat(64) }).ok).toBe(false);
  });
  it('canonical form ignores key order', () => {
    expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
  });
});
