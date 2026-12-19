import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const result = spawnSync('pnpm', ['exec', 'wxt', ...args], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    STORE_BUILD: '1',
  },
});

if (result.error) throw result.error;
process.exit(result.status ?? 1);
