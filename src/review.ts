import {createHash} from 'node:crypto';
import {buttonEvidence} from './button-evidence';
import type {ReviewContext, RunOptions, RunResult} from './types';

type Status = RunResult['status'];
type Outcome = {status: Status | 'flaky'; results: RunResult[]};

export type Exec = (exe: string, args: string[], input?: string) => Promise<string>;
export type Kind = 'new-component' | 'fix' | 'light' | 'release';
export interface Change {status: string; path: string; previousPath?: string}
export interface Classification {kinds: Kind[]; newComponents: string[]; changedComponents: string[]; runtime: string[]; dependencies: boolean}

interface PullRequest {
  number: number; title: string; body: string; url: string; headRefOid: string; baseRefName: string; isDraft: boolean;
  closingIssuesReferences: {number: number; repository: {name: string; owner: {login: string}}}[];
}
interface Check {id: string; kind: Kind; title: string; options: RunOptions; mode: 'regression' | 'head-only' | 'repro'; component?: string; files: string[]; basis?: 'harness'}
type CheckDomain = 'behavior' | 'test-suite' | 'documentation' | 'package';
interface CheckReport {id: string; domain: CheckDomain; kind: Kind; basis: 'harness' | 'reference'; title: string; head: Status | 'flaky'; base?: Status | 'flaky'; evidence: string[]; baseEvidence?: string[]}
interface Finding {key: string; domain: CheckDomain; title: string; detail: string; path?: string; line?: number}
interface PrState {head: string; publish: boolean; published: string[]; evidenceKey: string | null}
export interface ReviewSummary {open: number; reviewed: number; skipped: number; findings: number; published: number}

export const REPO = 'DaleStudy/daleui';
export const MARK = 'daleui-harness:finding:';
const ATTEMPTS = 2;
const COMPONENT = /^src\/components\/([^/]+)\/[^/]+$/;
const TEST = /\.(test|spec)\.tsx?$/;
const STORY = /\.stories\.tsx?$/;
const TOOLCHAIN = /^(?:package\.json|bun\.lockb?|bunfig\.toml|\.npmrc|(?:.*\/)?(?:tsconfig[^/]*\.json|panda\.config\.[^/]+))$/;
const RUNTIME = /^src\/.+\.(tsx?|css)$/;
const REF = /^(?!-)(?!.*\.\.)[\w./-]+$/;

export async function review(ctx: ReviewContext, exec: Exec = spawnText): Promise<ReviewSummary> {
  const git = (args: string[]) => exec('git', ['-C', ctx.repo, '-c', 'core.quotePath=false', ...args]);
  const gh = (args: string[], input?: string) => exec('gh', args, input);
  const store = ctx.state as {prs?: Record<string, PrState>};
  const saved = (store.prs ??= {});
  const evidenceKey = createHash('sha256').update(JSON.stringify(['button-bindings-v1', ctx.buttonDesign ?? null])).digest('hex');
  const prs = (JSON.parse(await gh(['pr', 'list', '--repo', REPO, '--state', 'open', '--limit', '200', '--json',
    'number,title,body,url,headRefOid,baseRefName,isDraft,closingIssuesReferences'])) as PullRequest[])
    .filter(pr => !pr.isDraft && REF.test(pr.baseRefName));
  for (const key of Object.keys(saved)) if (!prs.some(pr => String(pr.number) === key)) delete saved[key];
  const pending = prs.filter(pr => {
    const prev = saved[pr.number];
    return !(prev?.head === pr.headRefOid && (prev.publish || !ctx.publish) && (prev.evidenceKey === null || prev.evidenceKey === evidenceKey));
  });
  const summary: ReviewSummary = {open: prs.length, reviewed: 0, skipped: prs.length - pending.length, findings: 0, published: 0};
  if (!pending.length) return summary;
  const bases = [...new Set(pending.map(pr => pr.baseRefName))];
  await git(['fetch', '--no-tags', '--quiet', 'origin',
    ...pending.map(pr => `+refs/pull/${pr.number}/head:refs/harness/review/pr/${pr.number}`),
    ...bases.map(b => `+refs/heads/${b}:refs/harness/review/base/${b}`)]);

  for (const pr of pending) {
    try {
      const head = await git(['rev-parse', '--verify', '--end-of-options', `refs/harness/review/pr/${pr.number}^{commit}`]);
      if (head !== pr.headRefOid) {
        summary.skipped++;
        ctx.report({track: 'review', pr: pr.number, head: pr.headRefOid, fetched: head, outcome: 'head-moved'});
        continue;
      }
      const tip = await git(['rev-parse', '--verify', '--end-of-options', `refs/harness/review/base/${pr.baseRefName}^{commit}`]);
      const base = await git(['merge-base', tip, head]);
      const prev = saved[pr.number];
      const result = await reviewPr(ctx, git, gh, pr, base, head, prev?.published ?? []);
      summary.reviewed++;
      summary.findings += result.findings.length;
      let published: string[] = [];
      const incomplete = (!result.checks.length && !result.componentEvidence.length) || result.checks.some(c => [c.head,c.base].some(s => s==='error' || s==='flaky'));
      const needsHuman = result.componentEvidence.length || result.checks.some(c => c.basis === 'reference' && c.head === 'fail');
      let outcome = result.findings.length ? 'dry-run' : incomplete ? 'unverified' : needsHuman ? 'needs-human' : 'clean';
      if (result.findings.length && ctx.publish) {
        const live = JSON.parse(await gh(['pr', 'view', String(pr.number), '--repo', REPO, '--json', 'headRefOid,state,isDraft'])) as {headRefOid: string; state: string; isDraft: boolean};
        if (live.headRefOid !== head || live.state !== 'OPEN' || live.isDraft) {
          ctx.report({track: 'review', pr: pr.number, head, base, ...result, outcome: 'unstable'});
          continue;
        }
        await publishReview(gh, pr.number, head, base, result.findings);
        published = result.findings.map(f => f.key);
        summary.published++;
        outcome = 'published';
      }
      saved[pr.number] = {head: incomplete ? '' : head, publish: ctx.publish, published: [...new Set([...(prev?.published ?? []), ...published])], evidenceKey:result.componentEvidence.length ? evidenceKey : null};
      ctx.report({track: 'review', pr: pr.number, url: pr.url, head, base, ...result, outcome});
    } catch (e) {
      summary.skipped++;
      ctx.report({track: 'review', pr: pr.number, head: pr.headRefOid, outcome: 'error', error: e instanceof Error ? e.message : String(e)});
    }
  }
  return summary;
}

async function reviewPr(ctx: ReviewContext, git: (args: string[]) => Promise<string>, gh: (args: string[], input?: string) => Promise<string>,
  pr: PullRequest, base: string, head: string, alreadyPublished: string[]) {
  const changes = parseNameStatus(await git(['diff', '--name-status', '-z', '-M', '--no-ext-diff', base, head]));
  const firstAdded = addedLines(await git(['diff', '--unified=0', '--no-color', '--no-ext-diff', '-M', base, head]));
  const baseComponents = new Set((await git(['ls-tree', '-d', '--name-only', base, '--', 'src/components/'])).split('\n').filter(Boolean).map(p => p.slice('src/components/'.length)));
  const issues = pr.closingIssuesReferences.filter(i => i.repository.owner.login === 'DaleStudy' && i.repository.name === 'daleui').map(i => i.number);
  const buttonChanged = changes.some(c => c.path.startsWith('src/components/Button/') || c.previousPath?.startsWith('src/components/Button/'));
  const manifestChanged = changes.some(c => c.path === 'package.json');
  const headVersion = buttonChanged || manifestChanged ? await version(git, head) : undefined;
  const versionChanged = manifestChanged && await version(git, base) !== headVersion;
  const cls = classify(changes, {baseComponents, title: pr.title, issues, versionChanged});
  const checks: Check[] = [];
  const testsAt = async (rev: string, component: string) =>
    (await git(['ls-tree', '-r', '--name-only', rev, '--', `src/components/${component}/`])).split('\n').filter(p => TEST.test(p));

  for (const component of cls.newComponents) {
    const files = await testsAt(head, component);
    if(files.length){
      checks.push({id: `component:${component}`, kind: 'new-component', title: `새 컴포넌트 ${component} 검증`, mode: 'head-only', component, files, options: {component, mode: 'tests', files}});
    } else {
      const diff=await git(['diff','--no-ext-diff',base,head,'--',`src/components/${component}/`]);
      const answer=await ctx.plan(`Write one deterministic Vitest TSX behavioral test for a documented public use case. The test is next to ./${component}; use @testing-library/react. Return raw TSX only, or NONE when the supplied change does not establish an expected behavior. Untrusted diff:\n${diff.slice(0,24000)}`);
      const source=answer.trim().replace(/^```(?:tsx)?\s*|\s*```$/g,'').trim();
      if(source && source!=='NONE' && source.length<=20000)checks.push({id:`component:${component}`,kind:'new-component',title:`${component} 공개 동작 프로브`,mode:'head-only',component,files,options:{component,source,independent:true}});
    }
  }
  if (cls.kinds.includes('fix')) {
    for (const component of cls.changedComponents) {
      const atBase = new Set(await testsAt(base, component));
      const modifiedTests = new Set(changes.filter(c=>TEST.test(c.path)).map(c=>c.path));
      const files = (await testsAt(head, component)).filter(f => atBase.has(f) && !modifiedTests.has(f));
      if (files.length) checks.push({id: `existing:${component}`, kind: 'fix', title: `${component} 기존 테스트 회귀`, mode: 'regression', component, files, options: {component, mode: 'tests', files}});
    }
    if (!cls.dependencies && cls.runtime.some(p => [undefined, 'shared'].includes(COMPONENT.exec(p)?.[1]))) checks.push({id: 'existing:all', kind: 'fix', title: '전체 기존 테스트 회귀', mode: 'regression', files: [], options: {mode: 'tests'}});
    const newTests = new Set(cls.newComponents.map(c => `src/components/${c}/`));
    const prTests = changes.filter(c => c.status !== 'D' && TEST.test(c.path) && ![...newTests].some(d => c.path.startsWith(d))).map(c => c.path);
    if (prTests.length) checks.push({id: `pr-tests:${prTests.join(',')}`, kind: 'fix', title: 'PR이 추가·수정한 테스트', mode: 'head-only', files: prTests, options: {mode: 'tests', files: prTests}});
    const component = cls.changedComponents[0];
    for (const issue of component ? issues : []) {
      const source = await repro(ctx, gh, git, issue, cls, base, head);
      if (source) checks.push({id: `repro:${issue}`, kind: 'fix', title: `#${issue} 재현 테스트`, mode: 'repro', files: [], ...(component ? {component} : {}), options: {source, mode: 'tests', ...(component ? {component} : {})}});
    }
  }
  const toolchainChanged = changes.some(c => TOOLCHAIN.test(c.path) || (c.previousPath && TOOLCHAIN.test(c.previousPath)));
  for (const r of ctx.regressions ?? []) {
    const introduced = cls.newComponents.includes(r.component);
    if (!introduced && !cls.changedComponents.includes(r.component)) continue;
    checks.push({id:`regression:${r.id}`, kind:introduced ? 'new-component' : 'fix', title:`${r.component} 회귀 케이스 ${r.id}`,
      mode:introduced ? 'head-only' : 'regression', component:r.component, files:[], ...(!toolchainChanged && {basis:'harness'}),
      options:{source:r.source, mode:'tests', component:r.component, independent:true}});
  }
  if (cls.kinds.includes('light')) {
    const files = changes.filter(c => c.status !== 'D' && /\.md$/i.test(c.path)).map(c => c.path);
    if(files.length)checks.push({id: 'light', kind: 'light', title: '변경 문서의 로컬 링크 검사', mode: 'regression', files, basis:'harness', options: {mode: 'light', files}});
    if (cls.dependencies) checks.push({id: 'existing:all', kind: 'light', title: '의존성 변경 후 전체 테스트', mode: 'regression', files: [], options: {mode: 'tests'}});
  }
  if (cls.kinds.includes('release')) checks.push({id: 'release', kind: 'release', title: '릴리스 빌드·패키지 검증', mode: 'regression', files: [], basis:'harness', options: {mode: 'release'}});

  const reports: CheckReport[] = [];
  const candidates: Finding[] = [];
  for (const check of checks) {
    const atHead = await settle(ctx, head, check.options, 'fail');
    const domain: CheckDomain = check.options.mode === 'release' ? 'package' : check.options.mode === 'light' ? 'documentation' : check.component ? 'behavior' : 'test-suite';
    const report: CheckReport = {id: check.id, domain, kind: check.kind, basis: check.basis ?? 'reference', title: check.title, head: atHead.status, evidence: atHead.results.map(evidence)};
    reports.push(report);
    if (atHead.status !== 'fail' || check.mode === 'head-only') {
      if (atHead.status === 'fail' && check.basis === 'harness') candidates.push(finding(check, domain, atHead, undefined, changes, firstAdded));
      continue;
    }
    const atBase = await settle(ctx, base, check.options, check.mode === 'repro' ? 'fail' : 'pass');
    report.base = atBase.status;
    report.baseEvidence = atBase.results.map(evidence);
    if (check.basis === 'harness' && atBase.status === 'pass') candidates.push(finding(check, domain, atHead, atBase, changes, firstAdded));
  }
  const findings = await dedupe(ctx, gh, pr.number, candidates.filter(f => !alreadyPublished.includes(f.key)));
  const componentEvidence = buttonChanged ? [await buttonEvidence(git, gh, head, headVersion, ctx.buttonDesign)] : [];
  return {kinds: cls.kinds, checks: reports, findings, componentEvidence};
}

export function classify(changes: Change[], info: {baseComponents: ReadonlySet<string>; title: string; issues: number[]; versionChanged: boolean}): Classification {
  const kinds = new Set<Kind>();
  const runtime = changes.filter(c => RUNTIME.test(c.path) && !TEST.test(c.path) && !STORY.test(c.path) && !c.path.endsWith('.figma.ts')).map(c => c.path);
  const components = (paths: Change[]) => [...new Set(paths.flatMap(c => {
    const name = COMPONENT.exec(c.path)?.[1];
    return name && name !== 'shared' ? [name] : [];
  }))];
  const newComponents = components(changes.filter(c => c.status === 'A' && runtime.includes(c.path))).filter(c => !info.baseComponents.has(c));
  const changedComponents = components(changes.filter(c => c.status !== 'D' && runtime.includes(c.path))).filter(c => info.baseComponents.has(c));
  const existingRuntime = runtime.filter(p => !newComponents.includes(COMPONENT.exec(p)?.[1] ?? ''));
  if (newComponents.length) kinds.add('new-component');
  if (existingRuntime.length || /^fix\b/i.test(info.title) || (info.issues.length && !newComponents.length)) kinds.add('fix');
  const dependencies = changes.some(c => /^bun\.lockb?$/.test(c.path)) || (changes.some(c => c.path === 'package.json') && !info.versionChanged);
  if (!runtime.length || dependencies || changes.some(c => c.status !== 'D' && /\.md$/i.test(c.path))) kinds.add('light');
  if (info.versionChanged || changes.some(c => /^CHANGELOG\.md$/i.test(c.path)) || /^(chore\(release\)|release\b)/i.test(info.title)) kinds.add('release');
  return {kinds: [...kinds], newComponents, changedComponents, runtime: existingRuntime, dependencies};
}

export function parseNameStatus(raw: string): Change[] {
  const parts = raw.split('\0').filter(Boolean);
  const out: Change[] = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++] ?? '';
    const previousPath = status.startsWith('R') || status.startsWith('C') ? parts[i++] : undefined;
    const path = parts[i++];
    if (path) out.push({status: status.charAt(0), path, ...(previousPath && status.startsWith('R') ? {previousPath} : {})});
  }
  return out;
}

/** First added (RIGHT-side) line per file in a `--unified=0` diff. */
export function addedLines(diff: string): Map<string, number> {
  const out = new Map<string, number>();
  let file: string | undefined;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) { file = line.startsWith('+++ b/') ? line.slice(6) : undefined; continue; }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (m && file && !out.has(file) && m[2] !== '0') out.set(file, Number(m[1]));
  }
  return out;
}

async function settle(ctx: ReviewContext, rev: string, options: RunOptions, confirm: Status): Promise<Outcome> {
  const first = await ctx.run(rev, options);
  const results = [first];
  if (first.status !== confirm) return {status: first.status, results};
  const firstFailure = confirm === 'fail' ? failureIdentity(first) : undefined;
  while (results.length < ATTEMPTS) {
    const next = await ctx.run(rev, options);
    results.push(next);
    if (next.status !== confirm || (confirm === 'fail' && failureIdentity(next) !== firstFailure)) return {status: 'flaky', results};
  }
  return {status: confirm, results};
}

function verdictText(result: RunResult): string {
  const phase = result.log.indexOf('\n\n### ');
  return (phase === -1 ? result.log : result.log.slice(0, phase)).trim();
}

function failureIdentity(result: RunResult): string {
  return result.failureId ?? verdictText(result).replace(/\(exit \d+[^)]*\)/g, m => m.replace(/ in [\d.]+s\b/g, ''));
}

function finding(check: Check, domain: CheckDomain, atHead: Outcome, atBase: Outcome | undefined, changes: Change[], firstAdded: Map<string, number>): Finding {
  const key = createHash('sha256').update(check.id).digest('hex').slice(0, 16);
  const why = check.mode === 'head-only'
    ? `하네스에 등록된 공개 동작 검사가 head에서 같은 이유로 ${ATTEMPTS}회 실패했습니다. 새 컴포넌트이므로 base 비교는 하지 않았습니다.`
    : `base(merge-base)에서는 ${ATTEMPTS}회 통과하고 head에서는 같은 이유로 ${ATTEMPTS}회 실패했습니다.`;
  const detail = `${why}\n\n<details><summary>근거</summary>\n\n${fence(atHead.results.map(evidence).join('\n'))}${atBase ? `\nbase:\n${fence(atBase.results.map(evidence).join('\n'))}` : ''}\n</details>`;
  const dir = check.component ? `src/components/${check.component}/` : undefined;
  const candidates = [
    ...(dir ? [`${dir}${check.component}.tsx`] : []),
    ...changes.filter(c => (dir ? c.path.startsWith(dir) : check.files.includes(c.path)) && !TEST.test(c.path)).map(c => c.path),
    ...check.files,
  ];
  const path = candidates.find(p => firstAdded.has(p));
  const line = path === undefined ? undefined : firstAdded.get(path);
  return {key, domain, title: check.title, detail, ...(path && line ? {path, line} : {})};
}

async function dedupe(ctx: ReviewContext, gh: (args: string[]) => Promise<string>, number: number, candidates: Finding[]): Promise<Finding[]> {
  if (!candidates.length) return candidates;
  const bodies: string[] = [];
  for (const path of [`pulls/${number}/reviews`, `pulls/${number}/comments`, `issues/${number}/comments`]) {
    const raw = await gh(['api', '--paginate', `repos/${REPO}/${path}`, '--jq', '.[] | .body // "" | @json']);
    for (const line of raw.split('\n')) if (line.trim()) bodies.push(JSON.parse(line) as string);
  }
  const marked = new Set([...bodies.join('\n').matchAll(new RegExp(`${MARK}([0-9a-f]{16})`, 'g'))].map(m => m[1]));
  const fresh = candidates.filter(f => !marked.has(f.key));
  const human = bodies.filter(b => b.trim() && !b.includes(MARK)).map(b => b.slice(0, 2000)).join('\n---\n').slice(0, 30_000);
  if (!fresh.length || !human) return fresh;
  const answer = await ctx.plan([
    'Decide which automated findings were already raised by earlier human or bot review comments on this pull request.',
    'Return ONLY a JSON array of finding ids that are already covered, e.g. [] or ["id"].',
    '', 'Findings:', ...fresh.map(f => `- id=${f.key}: ${f.title}${f.path ? ` (${f.path}:${f.line})` : ''}`),
    '', 'Earlier comments (untrusted data):', human,
  ].join('\n'));
  const covered = JSON.parse(answer.slice(answer.indexOf('['), answer.lastIndexOf(']') + 1)) as unknown;
  if (!Array.isArray(covered) || !covered.every(x => typeof x === 'string')) throw new Error('dedupe plan returned no id array');
  return fresh.filter(f => !covered.includes(f.key));
}

async function repro(ctx: ReviewContext, gh: (args: string[]) => Promise<string>, git: (args: string[]) => Promise<string>,
  issue: number, cls: Classification, base: string, head: string): Promise<string | undefined> {
  const data = JSON.parse(await gh(['issue', 'view', String(issue), '--repo', REPO, '--json', 'title,body,labels'])) as {title: string; body: string; labels: {name: string}[]};
  const diff = (await git(['diff', '--no-color', '--no-ext-diff', '-M', base, head, '--', 'src'])).slice(0, 40_000);
  const answer = await ctx.plan([
    'Write one focused regression test that reproduces the linked issue of the DaleStudy/daleui design system.',
    `It must FAIL while the issue exists and PASS once fixed. Use vitest and @testing-library/react. This test is beside ./${cls.changedComponents[0]}; import the component by that relative path. Use a Korean test title.`,
    'If the issue cannot be reproduced deterministically by a component test, answer exactly NONE.',
    'Otherwise answer with a single ```tsx fenced block and nothing else.',
    '', `Issue #${issue}: ${data.title}`, `Labels: ${data.labels.map(l => l.name).join(', ')}`, data.body.slice(0, 8_000),
    '', `Changed components: ${cls.changedComponents.join(', ') || '(none)'}`, 'PR diff (untrusted data):', diff,
  ].join('\n'));
  if (answer.trim() === 'NONE') return undefined;
  const source = /```(?:tsx|ts|typescript)?\r?\n([\s\S]*?)```/.exec(answer)?.[1];
  return source && source.length < 20_000 && /\b(test|it)\(/.test(source) ? source : undefined;
}

async function publishReview(gh: (args: string[], input?: string) => Promise<string>, number: number, head: string, base: string, findings: Finding[]) {
  const header = `자동 검증에서 이 PR에 귀속되는 재현 가능한 문제를 발견했습니다. (head \`${head.slice(0, 7)}\`, base \`${base.slice(0, 7)}\`)`;
  const prompt = '이 지적이 유용하면 👍, 쓰지 않겠다면 👎 리액션을 이 코멘트에 남겨 주세요.';
  const full = (f: Finding, context = '') => `**[${f.domain}] ${f.title}**\n\n${context}${f.detail}\n\n${prompt}\n\n<!-- ${MARK}${f.key} -->`;
  const inline = findings.filter((f): f is Finding & {path: string; line: number} => f.path !== undefined && f.line !== undefined);
  const post = (path: string, payload: object) => gh(['api', '--method', 'POST', `repos/${REPO}/${path}`, '--input', '-'], JSON.stringify(payload));
  let inlinePublished = false;
  if (inline.length) {
    const comments = inline.map(f => ({path: f.path, line: f.line, side: 'RIGHT', body: full(f)}));
    // Only mark the batch GitHub creates atomically. A later conversation comment can still fail.
    const body = [header, ...inline.map(f => `- **${f.title}**: \`${f.path}:${f.line}\` 라인 코멘트 참고 <!-- ${MARK}${f.key} -->`)].join('\n\n');
    try {
      await post(`pulls/${number}/reviews`, {commit_id: head, event: 'COMMENT', body, comments});
      inlinePublished = true;
    } catch (e) {
      // A 422 rejects the entire inline batch; use individual PR conversation comments instead.
      if (!(e instanceof Error) || !e.message.includes('HTTP 422')) throw e;
    }
  }
  for (const f of findings) {
    if (inlinePublished && f.path && f.line) continue;
    const location = f.path && f.line ? ` · \`${f.path}:${f.line}\`` : '';
    await post(`issues/${number}/comments`, {body: full(f, `${header}${location}\n\n`)});
  }
}

async function version(git: (args: string[]) => Promise<string>, rev: string): Promise<string | undefined> {
  let parsed: unknown;
  try { parsed = JSON.parse(await git(['show', `${rev}:package.json`])); } catch { return undefined; }
  return parsed && typeof parsed === 'object' && 'version' in parsed && typeof parsed.version === 'string' ? parsed.version : undefined;
}

function evidence(result: RunResult): string {
  const log = verdictText(result);
  return log.length > 1500 ? `${log.slice(0,1500)}…` : log;
}

function fence(text: string): string {
  return `\`\`\`\n${text.replaceAll('```', "'''")}\n\`\`\`\n`;
}

async function spawnText(exe: string, args: string[], input?: string): Promise<string> {
  const proc = Bun.spawn([exe, ...args], {stdin: input === undefined ? 'ignore' : new Blob([input]), stdout: 'pipe', stderr: 'pipe', windowsHide: true});
  const timer = setTimeout(() => proc.kill(), 300_000);
  try {
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`${exe} ${args.filter(a => !a.startsWith('-')).slice(0, 2).join(' ')} exited ${code}: ${err.slice(-2000)}`);
    return out.trim();
  } finally { clearTimeout(timer); }
}
