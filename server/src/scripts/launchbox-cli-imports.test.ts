import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RELATIVE_IMPORT = /['"](\.\.?\/[^'"]+\.(?:js|mjs))['"]/g;

/** Every file reachable from `entry` through relative imports. */
function collectImports(entry: string): Set<string> {
  const seen = new Set([entry]);
  const queue = [entry];
  for (let file = queue.shift(); file; file = queue.shift()) {
    for (const match of fs.readFileSync(file, 'utf8').matchAll(RELATIVE_IMPORT)) {
      const asWritten = path.resolve(path.dirname(file), match[1]);
      const target = fs.existsSync(asWritten) ? asWritten : asWritten.replace(/\.js$/, '.ts');
      if (fs.existsSync(target) && !seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return seen;
}

void test('the LaunchBox CLI never loads the single-line console', () => {
  // Importing it (directly, or through the metadata worker) turns console.log and console.table
  // into one-line JSON, which makes the CLI's reports unreadable.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const reached = [...collectImports(path.join(here, 'launchbox-cli.ts'))].map((file) =>
    path.basename(file)
  );
  assert.ok(reached.includes('copies.ts'), 'the walk follows the CLI imports');
  assert.equal(reached.includes('single-line-console.mjs'), false);
  assert.equal(reached.includes('single-line-console.ts'), false);
});
