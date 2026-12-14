import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

/**
 * Passphrase encryption for backups and the master-key copy. AES-256-GCM, key from scrypt (N=2^15, r=8, p=1).
 * File layout: "AISV1" | salt(16) | iv(12) | tag(16) | ciphertext. A wrong passphrase or any modified byte fails authentication.
 * No external tool (age/gpg) needed, so it works the same on a fresh Windows machine and on the server.
 */
const MAGIC = Buffer.from('AISV1');
const SALT = 16, IV = 12, TAG = 16;
const MIN_PASSPHRASE = 12;

export class VaultError extends Error {}

function key(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase.normalize('NFKC'), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
}

export function encrypt(plain: Buffer, passphrase: string): Buffer {
  if (passphrase.length < MIN_PASSPHRASE) throw new VaultError(`passphrase must be at least ${MIN_PASSPHRASE} characters`);
  const salt = randomBytes(SALT); const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', key(passphrase, salt), iv);
  c.setAAD(MAGIC);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}

export function decrypt(blob: Buffer, passphrase: string): Buffer {
  if (blob.length < MAGIC.length + SALT + IV + TAG || !blob.subarray(0, MAGIC.length).equals(MAGIC)) throw new VaultError('not an AI Studio vault file');
  let o = MAGIC.length;
  const salt = blob.subarray(o, (o += SALT)); const iv = blob.subarray(o, (o += IV)); const tag = blob.subarray(o, (o += TAG));
  const d = createDecipheriv('aes-256-gcm', key(passphrase, salt), iv);
  d.setAAD(MAGIC); d.setAuthTag(tag);
  try { return Buffer.concat([d.update(blob.subarray(o)), d.final()]); }
  catch { throw new VaultError('wrong passphrase or the file was modified'); }
}
