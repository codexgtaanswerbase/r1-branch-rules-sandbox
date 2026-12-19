import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trustedR2Runner } from '../scripts/a19-r2-runner-context.mjs';

const repo = 'developmentgtaanswerbase/gta-answerbase';
const target = { repositoryId: 1465918147, baseRef: 'main', baseSha: 'a'.repeat(40) };
const dispatched = {
  GITHUB_ACTIONS: 'true', GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REPOSITORY_ID: '1465918147', GITHUB_REPOSITORY: repo,
  GITHUB_REF: 'refs/heads/main', A19_TRUSTED_REF: 'refs/heads/main',
  GITHUB_SHA: target.baseSha, GITHUB_WORKFLOW_SHA: target.baseSha,
  GITHUB_WORKFLOW_REF: repo + '/.github/workflows/a19-r2-live.yml@refs/heads/main',
  GITHUB_ACTOR: 'manual-owner', GITHUB_TRIGGERING_ACTOR: 'manual-owner',
  A19_DISPATCHER: 'manual-owner', A19_LIVE_ENABLED: 'true',
};

test('only the first dispatch by the pinned operator can enter the live trial worker', () => {
  assert.equal(trustedR2Runner(dispatched, 'execute', target), true);
  for (const change of [
    { A19_LIVE_ENABLED: '' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_REF: 'refs/heads/feature' },
    { GITHUB_SHA: 'b'.repeat(40) },
    { GITHUB_WORKFLOW_SHA: 'b'.repeat(40) },
    { GITHUB_WORKFLOW_REF: repo + '/.github/workflows/a19-r2-live.yml@refs/heads/feature' },
    { GITHUB_TRIGGERING_ACTOR: 'another-writer' },
    { GITHUB_EVENT_NAME: 'schedule' },
    { GITHUB_EVENT_NAME: 'pull_request_target' },
    { GITHUB_EVENT_NAME: 'workflow_run' },
  ]) assert.equal(trustedR2Runner({ ...dispatched, ...change }, 'execute', target), false);
});

test('manual cleanup and emergency revoke remain available while live work is disabled', () => {
  const stopped = { ...dispatched, A19_LIVE_ENABLED: 'false' };
  assert.equal(trustedR2Runner(stopped, 'revoke', target), true);
  assert.equal(trustedR2Runner(stopped, 'attest', target), false);
  assert.equal(trustedR2Runner(stopped, 'execute', target), false);
  assert.equal(trustedR2Runner({ ...stopped, GITHUB_EVENT_NAME: 'schedule' }, 'revoke', target), false);
});
