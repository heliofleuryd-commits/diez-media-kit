// The site with a test login and no live keys, so trying things out never touches real data.
// Log in with: demo / local-test-password
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

let names = [];
try { names = [...readFileSync('.env.local', 'utf8').matchAll(/^([A-Z_]+)=/gm)].map(m => m[1]); } catch {}
const env = { ...process.env, ...Object.fromEntries(names.map(n => [n, ''])),
  ADMIN_USERNAME: 'demo', ADMIN_PASSWORD: 'local-test-password', ADMIN_JWT_SECRET: 'local-test-secret' };
spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '-p', '3001'], { stdio: 'inherit', env }).on('exit', c => process.exit(c ?? 0));
