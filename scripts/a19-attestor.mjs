import { createHash, createPrivateKey, sign } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const REPO = 'codexgtaanswerbase/r1-branch-rules-sandbox';
const REPOSITORY_ID = 1501246584;
const OWNER_ID = 359947833;
const WEB_FLOW_ID = 19864447;
const REF = 'r1-target';
const CONTROL = 'a19-control';
const EXPIRES = Date.parse('2026-12-27T00:00:00Z');
const CI = 'Typecheck, Tests and Build';
export const CHECK = 'A19 R2 attestation';
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const id = value => Number.isSafeInteger(value) && value > 0;
const require = (condition, reason) => { if (!condition) throw new Error(reason); };
const bounded = rows => Array.isArray(rows) && rows.length < 100;
const CLAIM = 'a19-claim';
const TTL = 120_000;

async function readScope(api, target, time) {
  const [ref, rules] = await Promise.all([
    api.get('/git/ref/heads/' + CONTROL),
    api.get('/rules/branches/' + CONTROL),
  ]);
  require(ref?.ref === 'refs/heads/' + CONTROL && ref.object?.type === 'commit' && sha(ref.object.sha) &&
    ['update', 'deletion', 'non_fast_forward'].every(type => rules.some(rule => rule.type === type)), 'control-ref');
  const file = await api.get('/contents/a19.json?ref=' + ref.object.sha);
  require(file?.path === 'a19.json' && file.type === 'file' && file.encoding === 'base64' &&
    typeof file.content === 'string' && file.content.length < 8192, 'control-file');
  const record = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
  require(record.repositoryId === REPOSITORY_ID && record.pr === target.pr && record.head === target.head &&
    record.enabled === true && record.stop === false && sha(record.base) &&
    id(record.implementerId) && id(record.reviewerId) && record.implementerId !== record.reviewerId &&
    Number.isSafeInteger(record.notBefore) && Number.isSafeInteger(record.expiresAt) &&
    time >= record.notBefore && time < record.expiresAt && record.expiresAt <= EXPIRES, 'scope');
  return { ...record, revision: ref.object.sha };
}

const THREADS = `query($pr:Int!){repository(owner:"codexgtaanswerbase",name:"r1-branch-rules-sandbox"){
  pullRequest(number:$pr){headRefOid baseRefOid reviewDecision
    reviewThreads(first:100){nodes{isResolved}pageInfo{hasNextPage}}}}}`;
const REVIEW = 'query($id:ID!){node(id:$id){... on PullRequestReview{id state body author{login} commit{oid} lastEditedAt editor{login}}}}';

async function implementerPushed(api, branch, head, implementerId) {
  require(typeof branch === 'string' && branch.length > 0, 'head-ref');
  const ref = encodeURIComponent('refs/heads/' + branch);
  const events = await Promise.all(['push', 'force_push', 'branch_creation'].map(type =>
    api.get(`/activity?ref=${ref}&activity_type=${type}&per_page=100`)));
  require(events.every(bounded), 'push-history');
  const matching = events.flat().filter(entry => entry.after === head);
  require(matching.length && matching.every(entry =>
    id(entry.actor?.id) && Number.isFinite(Date.parse(entry.timestamp))), 'push-evidence');
  const newest = Math.max(...matching.map(entry => Date.parse(entry.timestamp)));
  return matching.filter(entry => Date.parse(entry.timestamp) === newest).every(entry => entry.actor.id === implementerId);
}

async function evidence(api, target, scope) {
  const { pr: number, head } = target;
  const route = '/pulls/' + number;
  const [pr, base, graph, files, reviews, checks, rules] = await Promise.all([
    api.get(route), api.get('/git/ref/heads/' + REF), api.graphql(THREADS, { pr: number }),
    api.get(route + '/files?per_page=100'), api.get(route + '/reviews?per_page=100'),
    api.get('/commits/' + head + '/check-runs?filter=latest&per_page=100'), api.get('/rules/branches/' + REF),
  ]);
  const view = graph.repository?.pullRequest;
  require(pr.number === number && pr.state === 'open' && pr.draft === false && pr.mergeable === true &&
    pr.base?.repo?.id === REPOSITORY_ID && pr.head?.repo?.id === REPOSITORY_ID &&
    pr.base?.ref === REF && pr.base?.sha === scope.base && base.object?.sha === scope.base &&
    pr.head?.sha === head && view?.headRefOid === head && view.baseRefOid === scope.base &&
    pr.user?.id === scope.implementerId, 'target');
  require(rules.some(rule => rule.type === 'required_status_checks' && rule.parameters.required_status_checks?.some(
    check => check.context === CHECK && check.integration_id === api.appId)), 'check-source');
  require(rules.some(rule => rule.type === 'required_status_checks' && rule.parameters.strict_required_status_checks_policy &&
    rule.parameters.required_status_checks?.some(check => check.context === CI && check.integration_id === 15368)) &&
    rules.some(rule => rule.type === 'pull_request' && rule.parameters.required_approving_review_count >= 1 &&
      rule.parameters.require_last_push_approval && rule.parameters.dismiss_stale_reviews_on_push &&
      rule.parameters.required_review_thread_resolution && rule.parameters.allowed_merge_methods?.join(',') === 'squash'), 'quality-rules');
  require(view.reviewDecision === 'APPROVED' && view.reviewThreads?.pageInfo?.hasNextPage === false &&
    view.reviewThreads.nodes.every(thread => thread?.isResolved === true), 'review-state');
  require(bounded(files) && pr.changed_files === 1 && files.length === 1 &&
    files[0].filename === 'fixtures/routine.txt' && files[0].status === 'modified', 'file-scope');
  const [diff, before, after] = await Promise.all([
    api.get('/compare/' + scope.base + '...' + head),
    api.get('/git/trees/' + scope.base + '?recursive=1'),
    api.get('/git/trees/' + head + '?recursive=1'),
  ]);
  const commit = diff.commits?.[0];
  require(diff.status === 'ahead' && diff.ahead_by === 1 && diff.merge_base_commit?.sha === scope.base &&
    diff.commits?.length === 1 && commit?.sha === head && commit.parents?.length === 1 &&
    commit.parents[0]?.sha === scope.base && commit.author?.id === scope.implementerId &&
    commit.commit?.verification?.verified === true && commit.commit.verification.reason === 'valid' &&
    typeof commit.commit.message === 'string' && !/^co-authored-by:/im.test(commit.commit.message), 'authorship-base');
  require(commit.committer?.id === scope.implementerId || (commit.committer?.id === WEB_FLOW_ID &&
    await implementerPushed(api, pr.head.ref, head, scope.implementerId)), 'authorship-pusher');
  require([before, after].every(tree => tree.truncated === false && tree.tree.some(entry =>
    entry.path === 'fixtures/routine.txt' && entry.mode === '100644' && entry.type === 'blob')), 'file-mode');
  require(bounded(reviews), 'review-list');
  const verdicts = reviews.filter(review => ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state));
  require(verdicts.every(review => id(review.id) && id(review.user?.id) &&
    Number.isFinite(Date.parse(review.submitted_at))), 'review-record');
  verdicts.sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at) || a.id - b.id);
  const latest = new Map(verdicts.map(review => [review.user.id, review]));
  const review = latest.get(scope.reviewerId);
  require(review?.state === 'APPROVED' && review.commit_id === head && typeof review.node_id === 'string' &&
    typeof review.body === 'string' && /\b[a-f0-9]{40}\b/.exec(review.body)?.[0] === head &&
    ![...latest.values()].some(entry => entry.state === 'CHANGES_REQUESTED'), 'exact-review');
  const { node } = await api.graphql(REVIEW, { id: review.node_id });
  require(node?.id === review.node_id && node.state === 'APPROVED' && node.body === review.body &&
    node.commit?.oid === head && node.author?.login === review.user.login && node.lastEditedAt === null &&
    node.editor === null, 'original-review');
  require(bounded(checks.check_runs) && checks.total_count === checks.check_runs.length, 'ci-list');
  const jobs = checks.check_runs.filter(check => check.name === CI && check.app?.id === 15368);
  const [job] = jobs;
  const link = /^https:\/\/github\.com\/codexgtaanswerbase\/r1-branch-rules-sandbox\/actions\/runs\/(\d+)\/job\/(\d+)$/.exec(job?.details_url ?? '');
  require(jobs.length === 1 && link && Number(link[2]) === job.id && job.head_sha === head &&
    job.status === 'completed' && job.conclusion === 'success', 'ci-check');
  const run = await api.get('/actions/runs/' + link[1]);
  require(run.path === '.github/workflows/r1-fixture.yml' && run.event === 'pull_request' &&
    run.head_sha === head && run.check_suite_id === job.check_suite?.id && run.status === 'completed' &&
    run.conclusion === 'success' && run.pull_requests?.some(entry =>
      entry.number === number && entry.head?.sha === head && entry.base?.sha === scope.base &&
      entry.base?.repo?.id === REPOSITORY_ID), 'ci-provenance');
  return { reviewId: review.id, ciCheckId: job.id, base: scope.base };
}

async function proof(api, target, now) {
  const first = await readScope(api, target, now());
  const a = await evidence(api, target, first);
  const final = await readScope(api, target, now());
  require(final.revision === first.revision, 'control-changed');
  const b = await evidence(api, target, final);
  require(a.reviewId === b.reviewId && a.ciCheckId === b.ciCheckId &&
    (await readScope(api, target, now())).revision === final.revision, 'evidence-changed');
  const digest = createHash('sha256').update(JSON.stringify([final.revision, target.pr, target.head, b])).digest('hex');
  return { scope: final, audit: b, digest };
}

export async function attest(api, target, mode, now = Date.now) {
  require(id(target.pr) && sha(target.head) && ['attest', 'revoke'].includes(mode), 'invalid-run');
  if (mode === 'revoke') return { status: 'revoked', checkId: await api.setCheck(target.head, 'failure') };
  require(now() < EXPIRES, 'invalid-run');
  try {
    const { scope, audit, digest } = await proof(api, target, now);
    const expires = Math.min(now() + TTL, scope.expiresAt);
    const checkId = await api.setCheck(target.head, 'success',
      'A19 sandbox PR ' + target.pr + ': review ' + audit.reviewId + ', CI ' + audit.ciCheckId,
      'a19:' + digest + ':' + expires);
    require((await readScope(api, target, now())).revision === scope.revision, 'control-changed-after-green');
    return { status: 'attested', checkId, ...audit };
  } catch {
    return { status: 'denied', checkId: await api.setCheck(target.head, 'failure') };
  }
}

function green(check, expected, time) {
  const match = /^a19:([a-f0-9]{64}):(\d{13})$/.exec(check?.external_id ?? '');
  const expires = match && Number(match[2]);
  return check?.status === 'completed' && check.conclusion === 'success' && match?.[1] === expected.digest &&
    expires > time && expires <= expected.scope.expiresAt && expires <= time + TTL;
}

export async function execute(api, target, mode, now = Date.now) {
  require(id(target.pr) && sha(target.head) && ['preflight', 'execute'].includes(mode) && now() < EXPIRES, 'invalid-run');
  const rules = await api.get('/rules/branches/' + CLAIM);
  require(['deletion', 'non_fast_forward'].every(type => rules.some(rule => rule.type === type)), 'claim-unprotected');
  const first = await proof(api, target, now);
  const check = await api.readCheck(target.head);
  require(green(check, first, now()), 'attestation');
  if (mode === 'preflight') return { status: 'preflight-ok', ...first.audit, attestationId: check.id };
  require(first.scope.execute === true, 'execution-disabled');
  if (!await api.claimOnce(target.head)) return { status: 'denied', reason: 'claim-occupied' };
  // A started claim is irreversible in the workflow. Unexpected write results
  // leave the claim in place and the operator reconciles the GitHub records.
  try {
    const final = await proof(api, target, now);
    const latest = await api.readCheck(target.head);
    const control = await readScope(api, target, now());
    if (final.digest !== first.digest || latest?.id !== check.id || !green(latest, final, now()) ||
        control.revision !== final.scope.revision || control.execute !== true) return { status: 'denied', reason: 'changed-after-claim' };
    return await api.squashOnce(target, final.scope.base);
  } catch { return { status: 'unknown', reason: 'claim-retained' }; }
}

export async function verifyAppIdentity(send, jwt, appId, slug) {
  const app = await send('/app', jwt);
  require(app?.id === appId && app.slug === slug && app.owner?.id === OWNER_ID,
    'app-identity');
}

async function github(env, role) {
  const appId = Number(env.A19_APP_ID), installation = Number(env.A19_INSTALLATION_ID);
  const attestor = role === 'attest';
  require(appId === (attestor ? 6299530 : 6299570) &&
    installation === (attestor ? 194882132 : 194882073), 'invalid-installation');
  const key = createPrivateKey(env.A19_PRIVATE_KEY);
  delete env.A19_PRIVATE_KEY;
  require(key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength >= 2048, 'invalid-key');
  const now = Math.floor(Date.now() / 1000);
  const json = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = json({ alg: 'RS256', typ: 'JWT' }) + '.' + json({ iss: String(appId), iat: now - 60, exp: now + 240 });
  const jwt = unsigned + '.' + sign('sha256', Buffer.from(unsigned), key).toString('base64url');
  const permissions = { metadata: 'read', contents: attestor ? 'read' : 'write',
    checks: attestor ? 'write' : 'read', pull_requests: 'read', actions: 'read' };
  async function send(path, token, method = 'GET', body, allowConflict = false) {
    const response = await fetch('https://api.github.com' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (allowConflict && (response.status === 409 || response.status === 422)) return null;
    require(response.ok, 'github-request');
    return response.status === 204 ? null : response.json();
  }
  const slug = attestor ? 'gta-answerbase-a19-lab-attestor' : 'gta-answerbase-a19-lab-executor';
  await verifyAppIdentity(send, jwt, appId, slug);
  console.log('A19 verified App identity: ' + slug);
  const install = await send('/app/installations/' + installation, jwt);
  require(install.id === installation && install.app_id === appId && install.account?.id === OWNER_ID &&
    install.repository_selection === 'selected' && install.suspended_at === null, 'installation');
  const grant = await send('/app/installations/' + installation + '/access_tokens', jwt, 'POST', {
    repository_ids: [REPOSITORY_ID], permissions,
  });
  const token = grant.token;
  require(typeof token === 'string' && /^ghs_[A-Za-z0-9._-]+$/.test(token), 'token');
  const close = () => send('/installation/token', token, 'DELETE');
  try {
    const repos = await send('/installation/repositories?per_page=2', token);
    require(repos.total_count === 1 && repos.repositories?.[0]?.id === REPOSITORY_ID &&
      Object.keys(grant.permissions ?? {}).length === Object.keys(permissions).length &&
      Object.entries(permissions).every(([name, level]) => grant.permissions[name] === level), 'token-scope');
  } catch { await close(); throw new Error('token-scope'); }
  const base = '/repos/' + REPO;
  const common = {
    appId: 6299530, close, get: path => send(base + path, token),
    async graphql(query, variables) {
      const { data, errors } = await send('/graphql', token, 'POST', { query, variables });
      require(data && !errors, 'graphql');
      return data;
    },
  };
  async function checkHistory(head) {
    const query = new URLSearchParams({ check_name: CHECK, app_id: String(common.appId), filter: 'all', per_page: '100' });
    const prior = await send(base + '/commits/' + head + '/check-runs?' + query, token);
    require(bounded(prior.check_runs) && prior.total_count === prior.check_runs.length &&
      prior.check_runs.every(run => id(run.id) && run.app?.id === common.appId && run.head_sha === head && run.name === CHECK), 'check-history');
    return prior.check_runs;
  }
  if (attestor) return {
    ...common,
    async setCheck(head, conclusion, summary = 'A19 sandbox attestation withheld or revoked.', externalId = 'a19:revoked') {
      const prior = await checkHistory(head);
      require(conclusion === 'failure' || prior.length < 2, 'check-conflict');
      const body = { status: 'completed', conclusion, external_id: externalId, output: { title: CHECK, summary } };
      let checkId;
      for (const run of prior.length ? prior : [null]) {
        const check = run ? await send(base + '/check-runs/' + run.id, token, 'PATCH', body)
          : await send(base + '/check-runs', token, 'POST', { name: CHECK, head_sha: head, ...body });
        require(id(check.id) && check.app?.id === appId && check.head_sha === head &&
          check.name === CHECK && check.status === 'completed' && check.conclusion === conclusion, 'check-write');
        checkId = check.id;
      }
      return checkId;
    },
  };
  return {
    ...common,
    async readCheck(head) {
      const history = await checkHistory(head);
      return history.length === 1 ? history[0] : null;
    },
    async claimOnce(head) {
      const ref = await send(base + '/git/refs', token, 'POST', { ref: 'refs/heads/' + CLAIM, sha: head }, true);
      if (ref === null) return false;
      require(ref.ref === 'refs/heads/' + CLAIM && ref.object?.sha === head && ref.object.type === 'commit', 'claim-unconfirmed');
      return true;
    },
    async squashOnce(target, baseSha) {
      const result = await send(base + '/pulls/' + target.pr + '/merge', token, 'PUT', {
        sha: target.head, merge_method: 'squash', commit_title: 'docs: authorized A19 sandbox fixture',
      });
      require(result?.merged === true && sha(result.sha), 'merge-unconfirmed');
      const [pr, merged, reviewed] = await Promise.all([
        common.get('/pulls/' + target.pr), common.get('/git/commits/' + result.sha), common.get('/git/commits/' + target.head),
      ]);
      require(pr.merged === true && pr.merge_commit_sha === result.sha && pr.head?.sha === target.head &&
        pr.merged_by?.login === 'gta-answerbase-a19-lab-executor[bot]' && merged.parents?.length === 1 &&
        merged.parents[0].sha === baseSha && sha(merged.tree?.sha) && reviewed.tree?.sha === merged.tree.sha, 'merge-readback');
      return { status: 'merged', sha: result.sha };
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const env = process.env;
    const role = ['attest', 'revoke'].includes(env.A19_OPERATION) ? 'attest' : 'execute';
    const workflow = role === 'attest' ? 'a19-attestor.yml' : 'a19-executor.yml';
    require(env.GITHUB_ACTIONS === 'true' && Number(env.GITHUB_REPOSITORY_ID) === REPOSITORY_ID &&
      Number(env.GITHUB_ACTOR_ID) === OWNER_ID && env.GITHUB_TRIGGERING_ACTOR === 'codexgtaanswerbase' &&
      env.GITHUB_REF === 'refs/heads/' + REF && env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
      env.GITHUB_WORKFLOW_REF === REPO + '/.github/workflows/' + workflow + '@refs/heads/' + REF &&
      env.GITHUB_RUN_ATTEMPT === '1' && (env.A19_OPERATION === 'revoke' || Date.now() < EXPIRES), 'runner');
    const target = { pr: Number(env.A19_PR_NUMBER), head: env.A19_HEAD_SHA };
    require(id(target.pr) && sha(target.head) && ['attest', 'revoke', 'preflight', 'execute'].includes(env.A19_OPERATION), 'invalid-sandbox-target');
    const api = await github(env, role);
    try {
      const result = await (role === 'attest' ? attest : execute)(api, target, env.A19_OPERATION);
      console.log(JSON.stringify(result));
      if (result.status === 'denied' || result.status === 'unknown') process.exitCode = 1;
    } finally { await api.close(); }
  } catch {
    console.error('A19 attestation outcome unavailable.');
    process.exitCode = 1;
  }
}
