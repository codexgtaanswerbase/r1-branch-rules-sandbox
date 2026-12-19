import { execFileSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { encodeCommand, scopeDigest } from './autonomy-auth.mjs';
import { signedRecord } from './autonomy-owner-control.mjs';
import { a19ReleaseFiles, a19EffectiveRulesDigest } from './a19-r2-release.mjs';
import { a19RunnerProfile } from './a19-r2-runner-context.mjs';
import { rulesMatch } from './a19-r2-evidence.mjs';

const repositoryId = 1501246584;
const profile = a19RunnerProfile(repositoryId);
const baseRef = 'r1-target';
const executorId = 371107589;
const attesterAppId = 6299530;
const branches = [baseRef, profile.claimBranch, profile.controlBranch];
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;

export async function prepareTrial(input, rules, files, now = Date.now()) {
  const { pr, baseSha, headSha, stateSeedSha, implementerId, reviewerId, sequence,
    notBefore, expiresAt, mode } = input;
  if (!['stop', 'release'].includes(mode) ||
      ![pr, implementerId, reviewerId, sequence, sequence + 1, notBefore, expiresAt].every(positive) ||
      new Set([implementerId, reviewerId, executorId]).size !== 3 ||
      ![baseSha, headSha, stateSeedSha].every(sha) || files.baseSha !== baseSha ||
      new Set([baseSha, headSha, stateSeedSha]).size !== 3 ||
      notBefore >= expiresAt || expiresAt <= now) throw new Error('Invalid trial input');
  const stop = mode === 'stop';
  const rulesDigest = await a19EffectiveRulesDigest(
    async path => rules[path.split('/').at(-1)], baseRef, profile);
  const has = (branch, type) => rules[branch].some(rule => rule.type === type);
  if (!stop && (input.budgetAllows !== true || now < notBefore ||
      has(baseRef, 'update') || !rulesMatch(rules[baseRef], attesterAppId) ||
      !branches.slice(1).every(branch => has(branch, 'deletion') && has(branch, 'non_fast_forward')) ||
      !has(profile.controlBranch, 'update'))) throw new Error('Release blocked');
  const target = { repositoryId, baseRef, pr, headSha, baseSha, attesterAppId, stateSeedSha };
  const shared = { repositoryId, sequence, notBefore, expiresAt, stop };
  const scope = { id: pr, version: sequence, repositoryId, active: !stop,
    class: 'routine-documentation', paths: ['docs/sandbox/a19-proof.md'],
    startsAt: notBefore, expiresAt, implementerId, reviewerId, executorId };
  return {
    'aut-002-stop.json': { kind: 'aut-002-stop', ...shared },
    'a19-control.json': { kind: 'a19-scope', ...shared, target, scope,
      execute: !stop, budgetAllows: !stop, release: { ...files, rulesDigest } },
  };
}

export function signTrial(records, privateKey, publicKey) {
  if (privateKey.asymmetricKeyType !== 'ed25519' || !createPublicKey(privateKey).equals(publicKey)) {
    throw new Error('Wrong owner key');
  }
  return Object.fromEntries(Object.entries(records).map(([name, record]) => {
    const signature = sign(null, encodeCommand(record), privateKey).toString('base64url');
    const envelope = { record, signature };
    signedRecord(envelope, publicKey);
    return [name, envelope];
  }));
}

async function main([command, inputPath, previewPath, digest, keyPath, publicPath, output]) {
  const json = async path => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  const save = (path, data) => writeFile(path, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const input = await json(inputPath);
  const git = (...args) => execFileSync('git', args, { cwd: new URL('../', import.meta.url), encoding: 'utf8' }).trim();
  if (git('rev-parse', 'HEAD') !== input.baseSha || git('status', '--porcelain')) {
    throw new Error('Expected clean checkout of trial base');
  }
  const files = await a19ReleaseFiles(input.baseSha, profile);
  if (command === 'preview') {
    const get = path => JSON.parse(execFileSync('gh', ['api', '--method', 'GET',
      '-H', 'X-GitHub-Api-Version: 2022-11-28', 'repos/' + profile.repo + path],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    const repo = get('');
    if (repo.id !== repositoryId || repo.default_branch !== baseRef) throw new Error('Wrong repository');
    const rules = Object.fromEntries(branches.map(branch => [branch, get('/rules/branches/' + branch)]));
    const records = await prepareTrial(input, rules, files);
    if (input.mode === 'release') {
      const pr = get('/pulls/' + input.pr);
      const seed = get('/git/ref/heads/' + profile.claimBranch);
      if (pr.state !== 'open' || pr.draft !== false || pr.base.ref !== baseRef ||
          pr.base.sha !== input.baseSha || pr.head.sha !== input.headSha ||
          pr.head.repo.id !== repositoryId || pr.user.id !== input.implementerId ||
          seed.object.sha !== input.stateSeedSha) throw new Error('Target changed');
      const file = get('/contents/state/a19.json?ref=' + input.stateSeedSha);
      const state = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
      if (state.version !== 1 || state.slot !== null) throw new Error('Occupied seed');
    }
    const preview = { rules, records };
    await save(previewPath, preview);
    console.log(scopeDigest(preview));
    return;
  }
  if (command !== 'sign' || !output || process.argv.length !== 9) throw new Error('Invalid arguments');
  const preview = await json(previewPath);
  const records = await prepareTrial(input, preview.rules, files);
  if (scopeDigest(preview) !== digest || !isDeepStrictEqual(records, preview.records)) {
    throw new Error('Preview changed');
  }
  const publicKey = createPublicKey(await readFile(publicPath));
  const signed = signTrial(records, createPrivateKey(await readFile(keyPath)), publicKey);
  await mkdir(output, { mode: 0o700 });
  for (const [name, envelope] of Object.entries(signed)) await save(join(output, name), envelope);
  console.log('Both records signed and verified');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => {
    console.error('A19 preparation failed. Check the clean base, input, rules, preview, owner key and fresh output path.');
    process.exitCode = 1;
  });
}
