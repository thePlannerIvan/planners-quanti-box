#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-contract-test-'));
const fixture = (n) => path.join(root, 'evals/fixtures', n);
const run = (script, args, expected = 0) => {
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args], { encoding: 'utf8' });
  if (r.status !== expected) {
    process.stderr.write(r.stdout + r.stderr);
    throw new Error(`${script} returned ${r.status}; expected ${expected}`);
  }
};

try {
  const runDir = path.join(temp, 'run');
  fs.mkdirSync(runDir);
  const profile = {
    schema_version: '2.0',
    input: 'fixture',
    snapshot: { sha256: '45ab40f19e9058a7a00ba0cd4f8571db6bd02b7ca349d83c0cf481031cc1943d', bytes: 0 },
    row_count: 8,
    column_count: 2,
    columns: [{ name: 'channel', non_null: 8, missing: 0, inferred_type: 'string' }],
  };
  fs.writeFileSync(path.join(runDir, 'data-profile.json'), JSON.stringify(profile));
  fs.copyFileSync(fixture('smoke-plan.json'), path.join(runDir, 'plan.json'));
  run('quanti.mjs', ['check', runDir, '--stage', 'design']);
  fs.rmSync(path.join(runDir, 'plan.json'));
  run('quanti.mjs', ['check', runDir, '--stage', 'design'], 1);
  console.log('PASS v3.1 contracts (design stage requires data-profile.json + plan.json; missing plan rejected)');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
