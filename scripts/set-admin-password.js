// Creates a strong random admin password, stores only its scrypt hash in .env,
// and copies the password to the Windows clipboard (it is never printed or saved).
// Usage: node scripts/set-admin-password.js
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashPassword } from '../src/auth.js';

const envFile = join(import.meta.dirname, '..', '.env');
const password = randomBytes(18).toString('base64url'); // 24 characters
const line = `ADMIN_PASSWORD_HASH=${hashPassword(password)}`;

let env = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
env = /^ADMIN_PASSWORD_HASH=.*$/m.test(env) ? env.replace(/^ADMIN_PASSWORD_HASH=.*$/m, () => line) : `${env.trimEnd()}\n${line}\n`;
writeFileSync(envFile, env);

execFileSync('clip.exe', { input: password });
console.log('New admin password copied to the clipboard. Paste it into Brave\'s password manager now.');
console.log('Restart the server for it to take effect.');
