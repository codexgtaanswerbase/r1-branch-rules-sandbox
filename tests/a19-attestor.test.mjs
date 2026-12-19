import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attest, CHECK, execute, verifyAppIdentity } from '../scripts/a19-attestor.mjs';

test('App identity is verified by GET /app using the workflow JWT', async () => {
  const app = { id: 6299570, slug: 'gta-answerbase-a19-lab-executor', owner: { id: 359947833 } };
  const send = async (path, token) => {
    assert.equal(path, '/app');
    assert.equal(token, 'test-jwt');
    return app;
  };
  await verifyAppIdentity(send, 'test-jwt', app.id, app.slug);
  for (const response of [
    null,
    { ...app, id: 6299530 },
    { ...app, slug: 'gta-answerbase-a19-lab-attestor' },
    { ...app, owner: { id: 1 } },
  ]) {
    await assert.rejects(verifyAppIdentity(async () => response, 'test-jwt', app.id, app.slug),
      { message: 'app-identity' });
  }
  await assert.rejects(verifyAppIdentity(async () => { throw new Error('github-request'); },
    'test-jwt', app.id, app.slug), { message: 'github-request' });
});

const head = 'a'.repeat(40), base = 'b'.repeat(40), control = 'c'.repeat(40);
const target = { pr: 91, head };
const timestamp = Date.parse('2026-12-20T12:00:00Z');
const repo = { id: 1501246584 };

function fixture() {
  const record = { repositoryId: repo.id, pr: 91, head, base, enabled: true, stop: false,
    implementerId: 7, reviewerId: 8, notBefore: timestamp - 1, expiresAt: timestamp + 60_000 };
  const pr = { number: 91, draft: false, state: 'open', mergeable: true, user: { id: 7 }, changed_files: 1,
    base: { repo, ref: 'r1-target', sha: base }, head: { repo, ref: 'docs/fixture', sha: head } };
  const review = { id: 12, state: 'APPROVED', commit_id: head, body: 'APPROVED ' + head, node_id: 'PRR_fixture',
    submitted_at: '2026-12-20T11:00:00Z', user: { id: 8, login: 'reviewer' } };
  const node = { id: review.node_id, state: 'APPROVED', body: review.body, author: { login: 'reviewer' },
    commit: { oid: head }, lastEditedAt: null, editor: null };
  const ci = { id: 22, head_sha: head, name: 'Typecheck, Tests and Build', app: { id: 15368 },
    check_suite: { id: 11 }, status: 'completed', conclusion: 'success',
    details_url: 'https://github.com/codexgtaanswerbase/r1-branch-rules-sandbox/actions/runs/10/job/22' };
  const run = { path: '.github/workflows/r1-fixture.yml', event: 'pull_request', head_sha: head, check_suite_id: 11,
    status: 'completed', conclusion: 'success', pull_requests: [{ number: 91, head: { sha: head }, base: { sha: base, repo } }] };
  const file = { filename: 'fixtures/routine.txt', status: 'modified' };
  const required = { context: CHECK, integration_id: 9 };
  const tree = { truncated: false, tree: [{ path: file.filename, mode: '100644', type: 'blob' }] };
  const rules = [{ type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true,
    required_status_checks: [required, { context: ci.name, integration_id: 15368 }] } },
  { type: 'pull_request', parameters: { required_approving_review_count: 1, require_last_push_approval: true,
    dismiss_stale_reviews_on_push: true, required_review_thread_resolution: true, allowed_merge_methods: ['squash'] } }];
  const commit = { sha: head, parents: [{ sha: base }], author: { id: 7 }, committer: { id: 7 },
    commit: { message: 'docs: sandbox example', verification: { verified: true, reason: 'valid' } } };
  const pushed = { after: head, actor: { id: 7 }, timestamp: '2026-12-20T10:00:00Z' };
  const routes = new Map([
    ['/git/ref/heads/a19-control', { ref: 'refs/heads/a19-control', object: { type: 'commit', sha: control } }],
    ['/rules/branches/a19-control', ['update', 'deletion', 'non_fast_forward'].map(type => ({ type }))],
    ['/rules/branches/a19-claim', ['deletion', 'non_fast_forward'].map(type => ({ type }))],
    ['/pulls/91', pr],
    ['/git/ref/heads/r1-target', { object: { sha: base } }],
    ['/pulls/91/files?per_page=100', [file]],
    ['/pulls/91/reviews?per_page=100', [review]],
    ['/commits/' + head + '/check-runs?filter=latest&per_page=100', { total_count: 1, check_runs: [ci] }],
    ['/rules/branches/r1-target', rules],
    ['/compare/' + base + '...' + head, { status: 'ahead', ahead_by: 1, merge_base_commit: { sha: base }, commits: [commit] }],
    ['/activity?ref=refs%2Fheads%2Fdocs%2Ffixture&activity_type=push&per_page=100', [pushed]],
    ['/activity?ref=refs%2Fheads%2Fdocs%2Ffixture&activity_type=force_push&per_page=100', []],
    ['/activity?ref=refs%2Fheads%2Fdocs%2Ffixture&activity_type=branch_creation&per_page=100', []],
    ['/git/trees/' + base + '?recursive=1', tree],
    ['/git/trees/' + head + '?recursive=1', tree],
    ['/actions/runs/10', run],
  ]);
  const writes = [];
  const f = { record, review, node, ci, run, file, required, tree, pr, commit, pushed, routes, writes, afterGreen: null,
    afterClaim: null, check: null, claims: 0, squashes: 0, lostReply: false,
    api: {
      appId: 9,
      async get(path) {
        if (path === '/contents/a19.json?ref=' + control) return { path: 'a19.json', type: 'file', encoding: 'base64',
          content: Buffer.from(JSON.stringify(record)).toString('base64') };
        assert.ok(routes.has(path), path);
        return structuredClone(routes.get(path));
      },
      async graphql(query, variables) {
        if (variables.id) {
          assert.match(query, /lastEditedAt/);
          return { node: structuredClone(node) };
        }
        return { repository: { pullRequest: { headRefOid: head, baseRefOid: base, reviewDecision: 'APPROVED',
          reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } } } } };
      },
      async setCheck(sha, conclusion, summary, external_id) {
        assert.equal(sha, head);
        writes.push(conclusion);
        f.check = { id: 42, status: 'completed', conclusion, external_id };
        if (conclusion === 'success') f.afterGreen?.();
        return 42;
      },
      async readCheck(sha) { assert.equal(sha, head); return structuredClone(f.check); },
      async claimOnce(sha) {
        assert.equal(sha, head);
        if (f.claims) return false;
        f.claims++;
        f.afterClaim?.();
        return true;
      },
      async squashOnce(request, baseSha) {
        assert.deepEqual(request, target);
        assert.equal(baseSha, base);
        f.squashes++;
        if (f.lostReply) throw new Error('test response lost');
        return { status: 'merged', sha: 'd'.repeat(40) };
      },
    },
  };
  return f;
}

for (const [label, change] of [
  ['native CI red', f => { f.ci.conclusion = 'failure'; }],
  ['CI on the wrong base', f => { f.run.pull_requests[0].base.sha = head; }],
  ['replaced head', f => { f.pr.head.sha = base; }],
  ['same name from a different App', f => { f.required.integration_id = 13; }],
  ['stale review wording', f => { f.review.body = 'APPROVED ' + base; }],
  ['edited review wording', f => { f.node.lastEditedAt = '2026-12-20T11:01:00Z'; }],
  ['dismissed review', f => { f.review.state = 'DISMISSED'; }],
  ['reserved filename', f => { f.file.filename = 'reserved/policy.txt'; }],
  ['symlink', f => { f.tree.tree[0].mode = '120000'; }],
  ['unprotected control ref', f => { f.routes.set('/rules/branches/a19-control', []); }],
  ['expired scope', f => { f.record.expiresAt = timestamp; }],
  ['unverified web-flow commit', f => { f.commit.committer.id = 19864447; f.commit.commit.verification.verified = false; }],
  ['web-flow commit pushed by another writer', f => { f.commit.committer.id = 19864447; f.pushed.actor.id = 99; }],
]) {
  test('A19 denies ' + label, async () => {
    const f = fixture();
    change(f);
    assert.equal((await attest(f.api, target, 'attest', () => timestamp)).status, 'denied');
    assert.deepEqual(f.writes, ['failure']);
  });
}

test('A19 withdraws green when the protected record stops during publication', async () => {
  const f = fixture();
  f.afterGreen = () => { f.record.stop = true; };
  assert.equal((await attest(f.api, target, 'attest', () => timestamp)).status, 'denied');
  assert.deepEqual(f.writes, ['success', 'failure']);
});

test('A19 accepts verified web-flow only with the designated implementer as author and authenticated pusher', async () => {
  const f = fixture();
  f.commit.committer.id = 19864447;
  assert.equal((await attest(f.api, target, 'attest', () => timestamp)).status, 'attested');
});

test('A19 still allows revocation after the scope deadline', async () => {
  const f = fixture();
  const expired = () => Date.parse('2026-12-27T00:00:00Z');
  await assert.rejects(() => attest(f.api, target, 'attest', expired), /invalid-run/);
  assert.equal((await attest(f.api, target, 'revoke', expired)).status, 'revoked');
  assert.deepEqual(f.writes, ['failure']);
});

test('A19 can revoke the pinned head when the control ref is unavailable', async () => {
  const f = fixture();
  f.routes.clear();
  assert.deepEqual(await attest(f.api, target, 'revoke', () => timestamp), { status: 'revoked', checkId: 42 });
  assert.deepEqual(f.writes, ['failure']);
});

test('A19 has one positive path with exact review, source-pinned CI and pinned sandbox scope', async () => {
  const f = fixture();
  assert.deepEqual(await attest(f.api, target, 'attest', () => timestamp),
    { status: 'attested', checkId: 42, reviewId: 12, ciCheckId: 22, base });
  assert.deepEqual(f.writes, ['success']);
});

test('preflight checks fresh attestation without claiming or writing', async () => {
  const f = fixture();
  await attest(f.api, target, 'attest', () => timestamp);
  assert.equal((await execute(f.api, target, 'preflight', () => timestamp)).status, 'preflight-ok');
  await assert.rejects(() => execute(f.api, target, 'execute', () => timestamp), /execution-disabled/);
  assert.equal(f.claims, 0);
  assert.equal(f.squashes, 0);
});

test('execution rejects a still-green check whose binding expired', async () => {
  const f = fixture();
  f.record.expiresAt = timestamp + 240_000;
  f.record.execute = true;
  await attest(f.api, target, 'attest', () => timestamp);
  await assert.rejects(() => execute(f.api, target, 'execute', () => timestamp + 120_001), /attestation/);
  assert.equal(f.squashes, 0);
});

test('execution leaves the claim occupied if stop follows the claim', async () => {
  const f = fixture();
  f.record.execute = true;
  await attest(f.api, target, 'attest', () => timestamp);
  f.afterClaim = () => { f.record.stop = true; };
  assert.equal((await execute(f.api, target, 'execute', () => timestamp)).status, 'unknown');
  assert.equal(f.claims, 1);
  assert.equal(f.squashes, 0);
});

test('execution sends at most one squash and holds the claim after a lost reply', async () => {
  const f = fixture();
  f.record.execute = true;
  f.lostReply = true;
  await attest(f.api, target, 'attest', () => timestamp);
  const results = await Promise.all([
    execute(f.api, target, 'execute', () => timestamp),
    execute(f.api, target, 'execute', () => timestamp),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), ['denied', 'unknown']);
  assert.equal(f.claims, 1);
  assert.equal(f.squashes, 1);
});
