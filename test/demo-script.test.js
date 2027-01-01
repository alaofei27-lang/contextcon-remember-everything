'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('judge demo script runs end-to-end and labels itself not-Meko', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'demo.js')], { encoding: 'utf8' });
  assert.ok(out.includes('askedAgain=false'));
  assert.ok(out.includes('askedAgain=true'));
  assert.ok(out.includes('not Meko'));
  assert.ok(!out.includes('surprise cake at 21:00\n  planner'), 'private note must not print as planner-visible');
});
