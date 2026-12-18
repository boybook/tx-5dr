import { test } from 'node:test';
import assert from 'node:assert/strict';
import { includeActivity, buildNumber } from '../../packages/tauri-app/scripts/activity-policy.mjs';
test('required Apple Silicon builds fail closed and optional builds skip', () => {
  for (const sdk of ['26.6','27.2','invalid','']) {
    assert.throws(() => includeActivity('required', true, sdk));
    assert.equal(includeActivity('auto',true,sdk),false);
  }
  assert.equal(includeActivity('required',true,'27.3'),true);
  assert.equal(includeActivity('auto',false,'27.3'),false);
  assert.equal(includeActivity('disabled',true,'28.0'),false);
  assert.throws(() => includeActivity('unknown',true,'27.3'));
  assert.notEqual(buildNumber(Date.UTC(2026,10,1)),buildNumber(Date.UTC(2026,10,1)+10000));
});
