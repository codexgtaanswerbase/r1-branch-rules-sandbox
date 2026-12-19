import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trustedR2Runner } from '../scripts/a19-r2-runner-context.mjs';

const repo = 'developmentgtaanswerbase/gta-answerbase';
const target = { repositoryId: 1465918147, baseRef: 'main', baseSha: 'a'.repeat(40) };
const scheduled = {
  GITHUB_ACTIONS: 'true', GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'schedule',
  GITHUB_REPOSITORY_ID: '1465918147', GITHUB_REPOSITORY: repo,
  GITHUB_REF: 'refs/heads/main', A19_TRUSTED_REF: 'refs/heads/main',
  GITHUB_SHA: target.baseSha, GITHUB_WORKFLOW_SHA: target.baseSha,
  GITHUB_WORKFLOW_REF: repo + '/.github/workflows/a19-r2-live.yml@refs/heads/main',
  GITHUB_ACTOR: 'scheduled-owner', GITHUB_TRIGGERING_ACTOR: 'scheduled-owner', A19_SCHEDULER: 'scheduled-owner',
  A19_DISPATCHER: 'manual-owner', A19_LIVE_ENABLED: 'true',
};

test('only the pinned Main schedule can enter the scheduled worker', () => {
  assert.equal(trustedR2Runner(scheduled, 'execute', target), true);
  for (const change of [
    { A19_LIVE_ENABLED: '' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_REF: 'refs/heads/feature' },
    { GITHUB_SHA: 'b'.repeat(40) },
    { GITHUB_WORKFLOW_SHA: 'b'.repeat(40) },
    { GITHUB_WORKFLOW_REF: repo + '/.github/workflows/a19-r2-live.yml@refs/heads/feature' },
    { GITHUB_TRIGGERING_ACTOR: 'another-writer' },
    { GITHUB_EVENT_NAME: 'pull_request_target' },
    { GITHUB_EVENT_NAME: 'workflow_run' },
  ]) assert.equal(trustedR2Runner({ ...scheduled, ...change }, 'execute', target), false);
});

test('scheduled cleanup and manual emergency revoke remain available while live work is disabled', () => {
  const stopped = { ...scheduled, GITHUB_EVENT_NAME: 'workflow_dispatch', A19_LIVE_ENABLED: 'false',
    GITHUB_ACTOR: 'manual-owner', GITHUB_TRIGGERING_ACTOR: 'manual-owner' };
  assert.equal(trustedR2Runner(stopped, 'revoke', target), true);
  assert.equal(trustedR2Runner(stopped, 'attest', target), false);
  assert.equal(trustedR2Runner(stopped, 'execute', target), false);
  assert.equal(trustedR2Runner({ ...scheduled, A19_LIVE_ENABLED: 'false' }, 'revoke', target), true);
});
