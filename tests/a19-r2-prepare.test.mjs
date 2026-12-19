import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { prepareTrial, signTrial } from '../scripts/a19-r2-prepare.mjs';
import { signedRecord } from '../scripts/autonomy-owner-control.mjs';
import { a19ReleaseFiles } from '../scripts/a19-r2-release.mjs';
import { a19RunnerProfile } from '../scripts/a19-r2-runner-context.mjs';

const input = { mode: 'release', pr: 11, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40),
  stateSeedSha: 'c'.repeat(40), implementerId: 12, reviewerId: 13, sequence: 2,
  notBefore: 100, expiresAt: 200, budgetAllows: true };
const files = await a19ReleaseFiles(input.baseSha, a19RunnerProfile(1501246584));
const protectedRef = [{ type: 'deletion' }, { type: 'non_fast_forward' }];
const rules = {
  'a19-claim': protectedRef,
  'a19-control': [...protectedRef, { type: 'update' }],
  'r1-target': [...protectedRef, { type: 'required_linear_history' },
    { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true,
      required_status_checks: [{ context: 'Typecheck, Tests and Build', integration_id: 15368 },
        { context: 'A19 R2 attestation', integration_id: 6299530 }] } },
    { type: 'pull_request', parameters: { required_approving_review_count: 1,
      dismiss_stale_reviews_on_push: true, require_last_push_approval: true,
      required_review_thread_resolution: true, require_code_owner_review: true, allowed_merge_methods: ['squash'] } }],
};

test('sandbox signer creates bounded stop and release pairs verified by the owner reader', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  for (const mode of ['stop', 'release']) {
    const records = await prepareTrial({ ...input, mode }, rules, files, 120);
    const signed = signTrial(records, privateKey, publicKey);
    for (const envelope of Object.values(signed)) {
      assert.equal(signedRecord(envelope, publicKey).record.stop, mode === 'stop');
    }
    const control = signed['a19-control.json'].record;
    assert.equal(control.execute, mode === 'release');
    assert.equal(control.budgetAllows, control.execute);
    assert.deepEqual(control.scope.paths, ['docs/sandbox/a19-proof.md']);
    assert.equal(control.target.repositoryId, 1501246584);
    assert.throws(() => signTrial(records, privateKey, generateKeyPairSync('ed25519').publicKey));
    control.target.pr++;
    assert.throws(() => signedRecord(signed['a19-control.json'], publicKey));
  }
});

test('release rejects drift, budget denial, actor conflicts, stale time and hard stop', async () => {
  for (const change of [{ budgetAllows: false }, { reviewerId: 12 }, { notBefore: 130 },
    { expiresAt: 120 }, { headSha: input.baseSha }, { baseSha: 'd'.repeat(40) }, { mode: 'live' }]) {
    await assert.rejects(prepareTrial({ ...input, ...change }, rules, files, 120));
  }
  for (const change of [{ 'a19-control': protectedRef }, { 'a19-claim': [] },
    { 'r1-target': protectedRef }, { 'r1-target': [...rules['r1-target'], { type: 'update' }] }]) {
    await assert.rejects(prepareTrial(input, { ...rules, ...change }, files, 120));
  }
});
