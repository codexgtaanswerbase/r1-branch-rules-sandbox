import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { A19_STATE_PATH, createR2Claims } from '../scripts/a19-r2-claims.mjs';
import { createR2Collector } from '../scripts/a19-r2-evidence.mjs';
import { A19_CHECK, createR2GitHub } from '../scripts/a19-r2-github.mjs';
import { a19EffectiveRulesDigest, a19ReleaseFiles } from '../scripts/a19-r2-release.mjs';
import { a19RunnerProfile } from '../scripts/a19-r2-runner-context.mjs';
import { createR2ControlSource } from '../scripts/a19-r2-control.mjs';
import { encodeCommand } from '../scripts/autonomy-auth.mjs';
import { createR2Attester, createR2Executor } from '../scripts/a19-r2.mjs';

const target = {
  repositoryId: 1501246584, baseRef: 'r1-target', pr: 91, attesterAppId: 123,
  baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), stateSeedSha: '1'.repeat(40),
};
const path = 'docs/guide/example.md';
const sandboxProfile = a19RunnerProfile(target.repositoryId);
const sandboxStateRef = 'refs/heads/' + sandboxProfile.claimBranch;
const revision = 'd'.repeat(64);
const authority = {
  target, revision, stopClear: true, budgetAllows: true, executionAllowed: true,
  scope: {
    repositoryId: target.repositoryId, id: 21, version: 1, active: true, class: 'routine-documentation',
    paths: [path], startsAt: 1, expiresAt: 1_800_000_240_000, executorId: 101, implementerId: 102, reviewerId: 103,
  },
};

function fixture() {
  const { repositoryId, baseRef, pr, baseSha, headSha, attesterAppId } = target;
  const evidence = {
    complete: true, actorId: 101, rulesMatch: true, repositoryId, headRepositoryId: repositoryId,
    pr, baseRef, state: 'OPEN', draft: false, headSha, baseSha, mergeBaseSha: baseSha, mergeable: true,
    threadsResolved: true, prAuthorId: 102, lastPusherId: 102,
    files: [{ path, change: 'modified', mode: '100644', baseMode: '100644' }],
    commits: [{ oid: headSha, parent: baseSha, singleParent: true, attributionVerified: true, contributors: [102] }],
    effectiveReview: { id: 201, state: 'APPROVED', actorId: 103, commitSha: headSha, verdictSha: headSha },
    requiredCI: {
      id: 301, latest: true, name: 'Typecheck, Tests and Build', appId: 15368,
      workflow: '.github/workflows/r1-fixture.yml', headSha, baseSha, conclusion: 'success',
    },
  };
  const state = { time: 1_800_000_000_000, authority: structuredClone(authority), evidence, ref: target.stateSeedSha,
    check: null, mergeRequests: 0, afterClaim: null, afterPublish: null, failMerge: false };
  const commits = new Map([[state.ref, '{"version":1,"slot":null}']]);
  const transport = {
    async readRef(ref) { assert.equal(ref, sandboxStateRef); return state.ref; },
    async readFileAtCommit(sha, path) { assert.equal(path, A19_STATE_PATH); return commits.get(sha); },
    async createStateCommit({ parentSha, path, content }) {
      assert.equal(path, A19_STATE_PATH);
      const sha = createHash('sha1').update(parentSha + content).digest('hex');
      commits.set(sha, content);
      return sha;
    },
    async advanceRef({ ref, expectedSha, sha, force }) {
      assert.equal(ref, sandboxStateRef);
      assert.equal(force, false);
      if (state.ref !== expectedSha) return false;
      state.ref = sha;
      if (JSON.parse(commits.get(sha)).slot.status === 'started') await state.afterClaim?.();
      return true;
    },
  };
  const now = () => ++state.time;
  const response = (status, data) => ({ status, ok: status < 300, json: async () => structuredClone(data) });
  const api = role => createR2GitHub({
    owner: 'fake-owner', repo: 'sandbox', repositoryId, role, executorActorId: 101, getToken: async () => 'ghs_synthetic',
    async fetch(url, { method, body, redirect }) {
      assert.equal(redirect, 'error');
      const endpoint = new URL(url).pathname.replace('/repos/fake-owner/sandbox', '');
      if (!endpoint && method === 'GET') return response(200, { id: repositoryId });
      if (endpoint === '/commits/' + headSha + '/check-runs') {
        assert.equal(method, 'GET');
        return response(200, { total_count: state.check ? 1 : 0, check_runs: state.check ? [state.check] : [] });
      }
      if (endpoint === '/check-runs' || endpoint === '/check-runs/987') {
        assert.equal(role, 'attester');
        assert.equal(method, state.check ? 'PATCH' : 'POST');
        const change = JSON.parse(body);
        state.check = { id: 987, app: { id: attesterAppId }, name: A19_CHECK, head_sha: headSha, ...change };
        if (change.conclusion === 'success') await state.afterPublish?.();
        return response(method === 'POST' ? 201 : 200, state.check);
      }
      const result = 'c'.repeat(40);
      if (endpoint === `/pulls/${pr}` && method === 'GET') return response(200, {
        number: pr, merged: true, merge_commit_sha: result, merged_by: { id: state.wrongActor ? 99 : 101 },
        head: { sha: headSha }, base: { ref: baseRef, repo: { id: repositoryId } },
      });
      if (endpoint.startsWith('/git/commits/') && method === 'GET') return response(200, {
        sha: endpoint.split('/').at(-1), parents: [{ sha: baseSha }], tree: { sha: 'd'.repeat(40) },
      });
      assert.equal(endpoint, `/pulls/${pr}/merge`);
      assert.equal(role, 'executor');
      assert.equal(method, 'PUT');
      const request = JSON.parse(body);
      assert.equal(request.sha, headSha);
      assert.equal(request.merge_method, 'squash');
      state.mergeRequests++;
      if (state.failMerge) throw new Error('test network did not return a response');
      return response(200, { merged: true, sha: result });
    },
  });
  const common = { target, now, readControl: async () => structuredClone(state.authority),
    collect: async () => structuredClone(state.evidence) };
  const executor = () => {
    const github = api('executor');
    return createR2Executor({ ...common, ...github,
      claims: createR2Claims(transport, { seedRevision: target.stateSeedSha, stateRef: sandboxStateRef, now }) });
  };
  return { state, attester: createR2Attester({ ...common, ...api('attester') }), executor, api,
    slot: () => JSON.parse(commits.get(state.ref)).slot,
    appendFakeEmptySlot() {
      state.ref = '2'.repeat(40);
      commits.set(state.ref, '{"version":1,"slot":null}');
    },
  };
}

for (const [label, change] of [
  ['review dismissed', state => { state.evidence.effectiveReview.state = 'DISMISSED'; }],
  ['old verdict on a current GitHub review', state => { state.evidence.effectiveReview.verdictSha = target.baseSha; }],
  ['head changed', state => { state.evidence.headSha = 'c'.repeat(40); }],
  ['scope revoked', state => { state.authority.scope.active = false; }],
  ['scope elapsed', state => { state.time = authority.scope.expiresAt; }],
  ['stop set', state => { state.authority.stopClear = false; }],
  ['reserved path', state => { state.evidence.files[0].path = 'docs/automation/config.md'; }],
  ['CI turned red', state => { state.evidence.requiredCI.conclusion = 'failure'; }],
]) {
  test('A19 revokes a previously green check and denies execution when ' + label, async () => {
    const f = fixture();
    assert.equal((await f.attester.refresh()).status, 'attested');
    change(f.state);
    assert.equal((await f.executor()()).status, 'denied');
    assert.equal(f.state.mergeRequests, 0);
    assert.equal((await f.attester.refresh()).status, 'denied');
    assert.equal(f.state.check.conclusion, 'failure');
  });
}

test('A19 withdraws a just-published green check if the signed stop changes during publication', async () => {
  const f = fixture();
  f.state.afterPublish = () => { f.state.authority.stopClear = false; };
  assert.equal((await f.attester.refresh()).status, 'denied');
  assert.equal(f.state.check.conclusion, 'failure');
});

test('A19 accepts neither a same-name foreign check nor an expired native green check', async () => {
  const f = fixture();
  assert.equal((await f.attester.refresh()).status, 'attested');
  f.state.check.app.id++;
  assert.equal((await f.executor()()).status, 'denied');
  f.state.check.app.id--;
  f.state.time += 120_001;
  assert.equal((await f.executor()()).reason, 'attestation');
  assert.equal(f.state.mergeRequests, 0);
});

test('A19 stops after claiming and before sending when the shared stop is set', async () => {
  const f = fixture();
  await f.attester.refresh();
  f.state.afterClaim = () => { f.state.authority.stopClear = false; };
  assert.equal((await f.executor()()).reason, 'changed-before-send');
  assert.equal(f.slot().result.status, 'denied');
  assert.equal(f.state.mergeRequests, 0);
});

test('A19 does not consume a claim if the signed scope allows only attestation', async () => {
  const f = fixture();
  f.state.authority.executionAllowed = false;
  assert.equal((await f.attester.refresh()).status, 'attested');
  assert.deepEqual(await f.executor()(), { status: 'denied', reason: 'execution-disabled' });
  assert.equal(f.slot(), null);
  assert.equal(f.state.mergeRequests, 0);
});

test('A19 sends one head-pinned squash across competing workers and records the result', async () => {
  const f = fixture();
  assert.equal(typeof f.api('attester').squash, 'undefined');
  assert.equal(typeof f.api('executor').checks.pass, 'undefined');
  assert.equal((await f.attester.refresh()).status, 'attested');
  const results = await Promise.all([f.executor()(), f.executor()()]);
  assert.deepEqual(results.map(result => result.status).sort(), ['denied', 'merged']);
  assert.equal(f.state.mergeRequests, 1);
  assert.equal(f.slot().result.sha, 'c'.repeat(40));
  await f.attester.revoke();
  assert.equal(f.state.check.conclusion, 'failure');
});

test('A19 preserves an uncertain request across a restart and does not retry', async () => {
  const f = fixture();
  await f.attester.refresh();
  f.state.failMerge = true;
  assert.equal((await f.executor()()).status, 'unknown');
  assert.equal(f.slot().status, 'started');
  assert.equal((await f.executor()()).reason, 'occupied-or-consumed');
  assert.equal(f.state.mergeRequests, 1);
});

test('A19 leaves a successful API reply unconfirmed when the squash readback has the wrong actor', async () => {
  const f = fixture();
  await f.attester.refresh();
  f.state.wrongActor = true;
  assert.equal((await f.executor()()).status, 'unknown');
  assert.equal(f.slot().status, 'started');
  assert.equal(f.state.mergeRequests, 1);
});

test('A19 cannot reuse a spent claim by appending an empty slot', async () => {
  const f = fixture();
  await f.attester.refresh();
  assert.equal((await f.executor()()).status, 'merged');
  f.appendFakeEmptySlot();
  assert.equal((await f.executor()()).reason, 'occupied-or-consumed');
  assert.equal(f.state.mergeRequests, 1);
});

test('A19 collects exact-head review and CI from GitHub records and rejects a different CI base', async () => {
  const { baseSha, headSha, baseRef, repositoryId, pr, attesterAppId } = target;
  const repo = { id: repositoryId };
  const headBranch = 'docs/example';
  const ci = { id: 301, name: 'Typecheck, Tests and Build', head_sha: headSha, app: { id: 15368 },
    check_suite: { id: 3 }, status: 'completed', conclusion: 'success' };
  const linkedBase = { sha: baseSha, repo };
  const workflow = { id: 2, run_attempt: 1, check_suite_id: 3, path: '.github/workflows/r1-fixture.yml', event: 'pull_request',
    repository: repo, head_repository: repo, head_branch: headBranch, head_sha: headSha, status: 'completed',
    conclusion: 'success', pull_requests: [{ number: pr, head: { sha: headSha }, base: linkedBase }] };
  const verdict = { id: 201, node_id: 'PRR_fixture201', state: 'APPROVED', user: { id: 103, login: 'reviewer' }, submitted_at: '2026-01-01T00:00:00Z',
    commit_id: headSha, body: 'APPROVED op ' + headSha };
  const reviewNode = { id: verdict.node_id, state: 'APPROVED', commit: { oid: headSha }, body: verdict.body,
    author: { login: 'reviewer' }, lastEditedAt: null, editor: null };
  const tree = { truncated: false, sha: 'e'.repeat(40), tree: [{ path, type: 'blob', mode: '100644' }] };
  const rule = (type, parameters) => ({ type, parameters });
  const routes = new Map([
    ['', { ...repo, default_branch: baseRef, allow_auto_merge: false, allow_squash_merge: true,
      allow_merge_commit: false, allow_rebase_merge: false }],
    [`/pulls/${pr}`, { number: pr, state: 'open', draft: false, user: { id: 102 }, changed_files: 1, commits: 1,
      mergeable: true, base: { ref: baseRef, sha: baseSha, repo }, head: { ref: headBranch, sha: headSha, repo } }],
    [`/git/ref/heads/${baseRef}`, { ref: `refs/heads/${baseRef}`, object: { type: 'commit', sha: baseSha } }],
    [`/pulls/${pr}/files?per_page=100`, [{ filename: path, status: 'modified' }]],
    [`/pulls/${pr}/commits?per_page=100`, [{ sha: headSha, parents: [{ sha: baseSha }], author: { id: 102 }, committer: { id: 19864447 },
      commit: { message: 'docs: change', verification: { verified: true, reason: 'valid' } } }]],
    [`/pulls/${pr}/reviews?per_page=100`, [verdict]],
    [`/compare/${baseSha}...${headSha}`, { status: 'ahead', merge_base_commit: { sha: baseSha } }],
    [`/git/commits/${baseSha}`, { sha: baseSha, tree }],
    [`/git/commits/${headSha}`, { sha: headSha, tree }],
    [`/git/trees/${tree.sha}?recursive=1`, tree],
    [`/rules/branches/${baseRef}`, [
      rule('required_status_checks', { strict_required_status_checks_policy: true,
        required_status_checks: [{ context: ci.name, integration_id: 15368 }, { context: A19_CHECK, integration_id: attesterAppId }] }),
      rule('pull_request', { required_approving_review_count: 1, dismiss_stale_reviews_on_push: true,
        require_last_push_approval: true, required_review_thread_resolution: true, require_code_owner_review: true, allowed_merge_methods: ['squash'] }),
      rule('deletion'), rule('required_linear_history'), rule('non_fast_forward'),
    ]],
    ['/rules/branches/a19-claim', [rule('deletion'), rule('non_fast_forward')]],
    ['/rules/branches/a19-control', [rule('update'), rule('deletion'), rule('non_fast_forward')]],
    [`/commits/${headSha}/check-runs?filter=latest&per_page=100`, { total_count: 1, check_runs: [ci] }],
    [`/actions/workflows/r1-fixture.yml/runs?event=pull_request&per_page=100&head_sha=${headSha}`, { total_count: 1, workflow_runs: [workflow] }],
    ['/actions/runs/2/attempts/1/jobs?per_page=100', { total_count: 1, jobs: [{ ...ci, id: 5, run_id: 2,
      check_run_url: 'https://api.github.com/repos/fake-owner/sandbox/check-runs/301' }] }],
  ]);
  const collectorOptions = {
    owner: 'fake-owner', repo: 'sandbox', profile: sandboxProfile,
    async get(endpoint) {
      if (endpoint.startsWith('/activity?')) {
        return endpoint.includes('activity_type=push') ? [{ after: headSha, actor: { id: 102 }, timestamp: verdict.submitted_at }] : [];
      }
      assert.ok(routes.has(endpoint), endpoint);
      return structuredClone(routes.get(endpoint));
    },
    async graphql(query, variables) {
      if (variables.id) {
        assert.match(query, /lastEditedAt/);
        assert.equal(variables.id, verdict.node_id);
        return { node: structuredClone(reviewNode) };
      }
      return { repository: { pullRequest: { headRefOid: headSha, baseRefOid: baseSha, reviewDecision: 'APPROVED',
        reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } } } } };
    },
  };
  const collect = createR2Collector({ ...collectorOptions, role: 'executor' });
  const attest = createR2Collector({ ...collectorOptions, role: 'attester' });
  const current = await collect(target, authority.scope);
  assert.equal(current.rulesMatch, true);
  assert.equal(current.requiredCI.conclusion, 'success');
  assert.equal(current.effectiveReview.verdictSha, headSha);
  assert.equal(current.commits[0].attributionVerified, true);
  assert.deepEqual(current.commits[0].contributors, [102]);
  const mergeSettings = routes.get('');
  routes.set('', { ...repo, default_branch: baseRef });
  assert.deepEqual(await attest(target, authority.scope), current);
  assert.deepEqual(await collect(target, authority.scope), { complete: false });
  for (const allow_rebase_merge of [true, null]) {
    routes.set('', { ...mergeSettings, allow_rebase_merge });
    assert.deepEqual(await attest(target, authority.scope), { complete: false });
    assert.deepEqual(await collect(target, authority.scope), { complete: false });
  }
  routes.set('', mergeSettings);
  reviewNode.lastEditedAt = '2026-01-01T00:02:00Z';
  assert.equal((await collect(target, authority.scope)).effectiveReview, false);
  reviewNode.lastEditedAt = null;
  linkedBase.sha = 'c'.repeat(40);
  verdict.body = 'APPROVED op ' + baseSha;
  reviewNode.body = verdict.body;
  const stale = await collect(target, authority.scope);
  assert.equal(stale.requiredCI.latest, false);
  assert.equal(stale.effectiveReview.commitSha, headSha);
  assert.equal(stale.effectiveReview.verdictSha, baseSha);
});

test('release digests normalize only CRLF for runtime, workflow and CI', async () => {
  const calculate = text => a19ReleaseFiles(target.baseSha, sandboxProfile, async () => Buffer.from(text));
  const baseline = await calculate('a\nb\n');
  assert.deepEqual(await calculate('a\r\nb\r\n'), baseline);
  for (const changed of ['a\nb', 'a \nb\n', 'a\rb\n', '\ufeffa\nb\n']) {
    const result = await calculate(changed);
    for (const field of ['runtimeDigest', 'workflowDigest', 'ciWorkflowDigest']) {
      assert.notEqual(result[field], baseline[field]);
    }
  }
  await assert.rejects(a19ReleaseFiles(target.baseSha, sandboxProfile, async () => Buffer.from([255])));
});

test('A19 fingerprints the same runtime across environments and distinguishes workflow or rule changes', async () => {
  const sandbox = a19RunnerProfile(target.repositoryId);
  const live = a19RunnerProfile(1465918147);
  const read = async url => Buffer.from(url.pathname);
  const first = await a19ReleaseFiles(target.baseSha, sandbox, read);
  const second = await a19ReleaseFiles(target.baseSha, live, read);
  assert.equal(first.runtimeDigest, second.runtimeDigest);
  assert.notEqual(first.workflowDigest, second.workflowDigest);
  assert.notEqual(first.ciWorkflowDigest, second.ciWorkflowDigest);
  const rules = [{ type: 'pull_request', parameters: { required_approving_review_count: 1 } }, { type: 'deletion' }];
  const paths = [];
  const baseline = await a19EffectiveRulesDigest(async path => {
    paths.push(path);
    return rules;
  }, target.baseRef, sandbox);
  assert.deepEqual(paths, ['/rules/branches/r1-target', '/rules/branches/a19-claim', '/rules/branches/a19-control']);
  assert.equal(await a19EffectiveRulesDigest(async () => rules.toReversed(), target.baseRef, sandbox), baseline);
  assert.notEqual(await a19EffectiveRulesDigest(async () => rules, 'main', live), baseline);
  rules[0].parameters.required_approving_review_count = 2;
  assert.notEqual(await a19EffectiveRulesDigest(async () => rules, target.baseRef, sandbox), baseline);
  await assert.rejects(a19EffectiveRulesDigest(async () => [], target.baseRef, sandbox), /Incomplete A19 rules/);
});

test('sandbox R2 reads signed stop and scope on a19-control and denies changed effective rules', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const revision = 'e'.repeat(40);
  const now = 1_800_000_000_000;
  const dates = { sequence: 1, notBefore: 1, expiresAt: now + 240_001 };
  const releaseFiles = { baseSha: target.baseSha, runtimeDigest: 'a'.repeat(64),
    workflowDigest: 'b'.repeat(64), ciWorkflowDigest: 'c'.repeat(64) };
  const rules = [{ type: 'deletion' }, { type: 'non_fast_forward' }];
  const digest = await a19EffectiveRulesDigest(async () => rules, target.baseRef, sandboxProfile);
  const records = {
    'state/a19-control.json': { kind: 'a19-scope', repositoryId: target.repositoryId, target,
      scope: authority.scope, ...dates, stop: false, execute: true, budgetAllows: true,
      release: { ...releaseFiles, rulesDigest: digest } },
    'state/aut-002-stop.json': { kind: 'aut-002-stop', repositoryId: target.repositoryId, ...dates, stop: false },
  };
  const get = async endpoint => {
    if (endpoint === '') return { id: target.repositoryId };
    if (endpoint === '/git/ref/heads/a19-control') {
      return { ref: 'refs/heads/a19-control', object: { type: 'commit', sha: revision } };
    }
    if (endpoint.startsWith('/rules/branches/')) return rules;
    const [path, ref] = endpoint.replace('/contents/', '').split('?ref=');
    assert.equal(ref, revision);
    const record = records[path];
    const signature = sign(null, encodeCommand(record), privateKey).toString('base64url');
    const bytes = Buffer.from(JSON.stringify({ record, signature }));
    return { type: 'file', path, encoding: 'base64', content: bytes.toString('base64'),
      sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') };
  };
  const readControl = createR2ControlSource({ get, ownerKey: publicKey, target,
    executorActorId: authority.scope.executorId, releaseFiles, profile: sandboxProfile, now: () => now });
  assert.equal((await readControl()).stopClear, true);
  records['state/aut-002-stop.json'].stop = true;
  assert.equal((await readControl()).stopClear, false);
  rules.push({ type: 'update' });
  await assert.rejects(readControl(), /Invalid A19 scope/);
});
