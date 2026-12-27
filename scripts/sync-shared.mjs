// Copies the logic the website and the server share (prices, referral rules, message texts, totals)
// from ss-frontend into src/shared, so both sides always agree. Run it after changing any of these
// files in the frontend:  npm run sync-shared
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const front = resolve(root, process.env.FRONTEND_DIR ?? '../ss-frontend', 'src');
const out = join(root, 'src', 'shared');

const FILES = [
  'types.ts',
  'lib/utils.ts',
  'lib/quote.ts',
  'lib/messages.ts',
  'lib/jobs.ts',
  'lib/referrals.ts',
  'lib/insights.ts',
  'lib/pricing/engine.ts',
  'lib/pricing/defaults.ts',
  'lib/pricing/kit.ts',
];
// '@/store/db' is only imported for the DBData type, which src/shared/store-types.ts defines.
const ALIAS = { 'store/db': 'store-types' };

for (const file of FILES) {
  const dest = join(out, file);
  const source = readFileSync(join(front, file), 'utf8');
  const rewritten = source.replace(/from '@\/([^']+)'/g, (_match, target) => {
    let rel = relative(dirname(dest), join(out, ALIAS[target] ?? target)).split('\\').join('/');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    return `from '${rel}'`;
  });
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, `// Copied from ss-frontend/src/${file} by scripts/sync-shared.mjs. Edit it there, then run: npm run sync-shared\n${rewritten}`);
  console.log(`copied ${file}`);
}
