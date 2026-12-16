import {createHash} from 'node:crypto';
import {buttonEvidence} from './button-evidence';
import {behaviorRules, type Observation} from './behavior';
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
interface CheckReport {
  id: string; component?: string; domain: CheckDomain; kind: Kind; basis: 'harness' | 'reference'; title: string;
  head: Outcome['status']; base?: Outcome['status']; evidence: string[]; baseEvidence?: string[];
  observations?: Observation[][]; baseObservations?: Observation[][];
}
type CoverageStatus = 'pass' | 'fail' | 'unverified';
interface ComponentCoverage {
  component: string; status: CoverageStatus;
  checks: Pick<CheckReport, 'id' | 'basis' | 'head' | 'base'>[];
  reason?: 'no-check' | 'no-probe' | 'execution';
}
interface IssueCoverage {
  issue: number; component?: string; status: CoverageStatus; check?: string;
  reason?: 'ambiguous-target' | 'no-target' | 'no-probe' | 'not-reproduced' | 'execution';
}
interface Coverage {components: ComponentCoverage[]; issues: IssueCoverage[]; incomplete: boolean}
interface Finding {key: string; domain: CheckDomain; title: string; detail: string; path?: string; line?: number}
interface PrState {head: string; publish: boolean; published: string[]; evidenceKey: string | null; mention?:number; retry?: boolean}
const reviewer = 'whatever-thinking-ai';
const summaryMark = 'daleui-harness:summary:';
const mentionPattern = new RegExp(String.raw`^@${reviewer}(?:\s+(?:다시\s*)?(?:리뷰|재검토|review)(?:해\s*주세요|해줘)?)?[.!]?\s*$`, 'i');
export interface ReviewSummary {
  open: number; reviewed: number; skipped: number; findings: number; published: number;
  coverage: (Coverage & {pr: number})[];
}

export const REPO = 'DaleStudy/daleui';
export const MARK = 'daleui-harness:finding:';
const ATTEMPTS = 2;
const COMPONENT = /^src\/components\/([A-Z][A-Za-z0-9]*|shared)\//;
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
  const evidenceKey = createHash('sha256').update(JSON.stringify(ctx.buttonDesign ?? null)).digest('hex');
  const prs = (JSON.parse(await gh(['pr', 'list', '--repo', REPO, '--state', 'open', '--limit', '200', '--json',
    'number,title,body,url,headRefOid,baseRefName,isDraft,closingIssuesReferences'])) as PullRequest[])
    .filter(pr => !pr.isDraft && REF.test(pr.baseRefName));
  for (const key of Object.keys(saved)) if (!prs.some(pr => String(pr.number) === key)) delete saved[key];
  const pending:PullRequest[] = [];
  const requests = new Map<number,number>();
  if (ctx.publish && prs.length) {
    const login = await gh(['api','user','--jq','.login']);
    if (login.toLowerCase() !== reviewer.toLowerCase()) throw Error(`게시 중단: ${reviewer} 인증이 필요합니다.`);
  }
  for (const pr of prs) {
    const prev = saved[pr.number];
    if (ctx.publish) {
      try {
        const mention = await latestRequest(gh,pr.number,prev?.mention ?? 0);
        if (mention) requests.set(pr.number,mention);
      } catch (error) {
        ctx.report({track:'review',pr:pr.number,outcome:'mention-error',error:String(error)});
        continue;
      }
    }
    if (requests.has(pr.number) || prev?.retry || prev?.head !== pr.headRefOid || (!prev.publish && ctx.publish) ||
        (prev.evidenceKey !== null && prev.evidenceKey !== evidenceKey)) pending.push(pr);
  }
  const summary: ReviewSummary = {open: prs.length, reviewed: 0, skipped: prs.length - pending.length, findings: 0, published: 0, coverage: []};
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
      summary.coverage.push({pr: pr.number, ...result.coverage});
      const needsHuman = result.componentEvidence.length || result.checks.some(c => c.head === 'fail');
      let outcome = result.findings.length ? 'dry-run' : result.coverage.incomplete ? 'unverified' : needsHuman ? 'needs-human' : 'clean';
      const mention = requests.get(pr.number);
      if ((result.findings.length || mention) && ctx.publish) {
        const live = JSON.parse(await gh(['pr', 'view', String(pr.number), '--repo', REPO, '--json', 'headRefOid,state,isDraft'])) as {headRefOid: string; state: string; isDraft: boolean};
        if (live.headRefOid !== head || live.state !== 'OPEN' || live.isDraft) {
          ctx.report({track: 'review', pr: pr.number, head, base, ...result, outcome: 'unstable'});
          continue;
        }
        await publishReview(gh, pr.number, head, base, result.findings, mention, result.coverage, result.confirmed);
        published = result.findings.map(f => f.key);
        summary.published++;
        outcome = 'published';
      }
      // A missing test or ambiguous target cannot improve by polling the same head.
      // Give execution failures one scheduled retry; a new head or mention still runs.
      const retry = result.checks.some(executionFailed) && !(prev?.head === head && prev.retry);
      saved[pr.number] = {head, retry, publish: ctx.publish, published: [...new Set([...(prev?.published ?? []), ...published])], evidenceKey:result.componentEvidence.length ? evidenceKey : null, mention:mention ?? prev?.mention};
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
  const issueCoverage: IssueCoverage[] = [];
  const components = new Set([...cls.newComponents, ...cls.changedComponents]);
  // A removed or renamed-away implementation still needs accounting even when
  // the head has no component directory in which to run a test.
  for (const change of changes) {
    const removed = change.status === 'D' ? change.path : change.previousPath;
    if (!removed || !isRuntime(removed)) continue;
    const name = COMPONENT.exec(removed)?.[1];
    if (name && name !== 'shared') components.add(name);
  }
  const testsAt = async (rev: string, component: string) =>
    (await git(['ls-tree', '-r', '--name-only', rev, '--', `src/components/${component}/`])).split('\n').filter(p => TEST.test(p));

  for (const component of cls.newComponents) {
    const files = await testsAt(head, component);
    if(files.length){
      checks.push({id: `component:${component}`, kind: 'new-component', title: `새 컴포넌트 ${component} 검증`, mode: 'head-only', component, files, options: {component, mode: 'tests', files}});
    } else {
      const diff=await git(['diff','--no-ext-diff',base,head,'--',`src/components/${component}/`]);
      const answer = await ctx.plan(`Write one deterministic Vitest TSX behavioral test for a documented public use case. Import the component from ./${component}; use @testing-library/react. Return raw TSX only, or NONE when the supplied change does not establish an expected behavior.\n${behaviorRules}\nUntrusted diff:\n${diff.slice(0,24000)}`);
      const source = probeSource(answer, component);
      if (source) checks.push({id:`component:${component}`,kind:'new-component',title:`${component} 공개 동작 프로브`,mode:'head-only',component,files,options:{component,source,independent:true}});
    }
  }
  if (cls.kinds.includes('fix')) {
    const modifiedTests = new Set(changes.filter(c => TEST.test(c.path)).map(c => c.path));
    for (const component of cls.changedComponents) {
      const atBase = new Set(await testsAt(base, component));
      const files = (await testsAt(head, component)).filter(f => atBase.has(f) && !modifiedTests.has(f));
      if (files.length) checks.push({id: `existing:${component}`, kind: 'fix', title: `${component} 기존 테스트 회귀`, mode: 'regression', component, files, options: {component, mode: 'tests', files}});
    }
    if (!cls.dependencies && cls.runtime.some(p => [undefined, 'shared'].includes(COMPONENT.exec(p)?.[1]))) checks.push({id: 'existing:all', kind: 'fix', title: '전체 기존 테스트 회귀', mode: 'regression', files: [], options: {mode: 'tests'}});
    // A combined Vitest verdict cannot tell us which component actually ran.
    const prTests = new Map<string | undefined, string[]>();
    for (const {path, status} of changes) {
      if (status === 'D' || !TEST.test(path)) continue;
      const name = COMPONENT.exec(path)?.[1];
      if (name && cls.newComponents.includes(name)) continue;
      const component = name && cls.changedComponents.includes(name) ? name : undefined;
      const files = prTests.get(component);
      if (files) files.push(path);
      else prTests.set(component, [path]);
    }
    for (const [component, files] of prTests) {
      checks.push({id: `pr-tests:${files.join(',')}`, kind: 'fix', title: 'PR이 추가·수정한 테스트', mode: 'head-only', component, files, options: {mode: 'tests', component, files}});
    }
    for (const issue of issues) {
      const plan = await repro(ctx, gh, git, issue, cls.changedComponents, components, base, head);
      if ('reason' in plan) {
        issueCoverage.push({issue, status: 'unverified', ...plan});
        continue;
      }
      const {component, source} = plan;
      checks.push({id: `repro:${issue}`, kind: 'fix', title: `#${issue} ${component} 재현 테스트`, mode: 'repro', component, files: [], options: {source, mode: 'tests', component}});
      issueCoverage.push({issue, component, status: 'unverified', check: `repro:${issue}`});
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
    const report: CheckReport = {id: check.id, component: check.component, domain, kind: check.kind, basis: check.basis ?? 'reference', title: check.title, head: atHead.status, evidence: atHead.results.map(evidence)};
    if (check.options.source) report.observations = atHead.results.map(r => r.observations ?? []);
    reports.push(report);
    if (check.mode === 'head-only' || (atHead.status !== 'fail' && !(check.mode === 'repro' && atHead.status === 'pass'))) {
      if (atHead.status === 'fail' && check.basis === 'harness') candidates.push(finding(check, domain, atHead, undefined, changes, firstAdded));
      continue;
    }
    const atBase = await settle(ctx, base, check.options, check.mode === 'repro' ? 'fail' : 'pass');
    report.base = atBase.status;
    report.baseEvidence = atBase.results.map(evidence);
    if (check.options.source) report.baseObservations = atBase.results.map(r => r.observations ?? []);
    if (check.basis === 'harness' && atBase.status === 'pass') candidates.push(finding(check, domain, atHead, atBase, changes, firstAdded));
  }
  const findings = await dedupe(ctx, gh, pr.number, candidates.filter(f => !alreadyPublished.includes(f.key)));
  const componentEvidence = buttonChanged ? [await buttonEvidence(git, gh, head, headVersion, ctx.buttonDesign)] : [];
  const coverage = coverageFor(components, cls.newComponents, reports, issueCoverage, componentEvidence.length > 0);
  return {kinds: cls.kinds, checks: reports, findings, componentEvidence, coverage, confirmed:candidates.length};
}

function executionFailed(check: CheckReport): boolean {
  return check.head === 'flaky' || check.head === 'error' || check.base === 'flaky' || check.base === 'error';
}

function coverageFor(names: Set<string>, introduced: string[], reports: CheckReport[], issues: IssueCoverage[], hasDesign: boolean): Coverage {
  const components: ComponentCoverage[] = [];
  for (const component of names) {
    const scoped = reports.filter(r => r.component === component);
    const checks = scoped.map(({id, basis, head, base}) => ({id, basis, head, base}));
    if (!checks.length) components.push({component, checks, status: 'unverified', reason: introduced.includes(component) ? 'no-probe' : 'no-check'});
    else if (scoped.some(executionFailed)) components.push({component, checks, status: 'unverified', reason: 'execution'});
    else components.push({component, checks, status: scoped.some(c => c.head === 'fail') ? 'fail' : 'pass'});
  }
  for (const issue of issues) {
    if (!issue.check) continue;
    const report = reports.find(r => r.id === issue.check)!;
    if (executionFailed(report)) issue.reason = 'execution';
    else if (report.base !== 'fail') issue.reason = 'not-reproduced';
    else issue.status = report.head === 'pass' ? 'pass' : 'fail';
  }
  const incomplete = (!reports.length && !hasDesign) || reports.some(executionFailed) ||
    components.some(c => c.status === 'unverified') || issues.some(i => i.status === 'unverified');
  return {components, issues, incomplete};
}

function isRuntime(path: string): boolean {
  return RUNTIME.test(path) && !TEST.test(path) && !STORY.test(path) && !path.endsWith('.figma.ts');
}

export function classify(changes: Change[], info: {baseComponents: ReadonlySet<string>; title: string; issues: number[]; versionChanged: boolean}): Classification {
  const kinds = new Set<Kind>();
  const runtime = changes.filter(c => isRuntime(c.path)).map(c => c.path);
  const components = (paths: Change[]) => [...new Set(paths.flatMap(c => {
    const name = COMPONENT.exec(c.path)?.[1];
    return name && name !== 'shared' ? [name] : [];
  }))];
  const newComponents = components(changes.filter(c => c.status !== 'D' && runtime.includes(c.path))).filter(c => !info.baseComponents.has(c));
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
  const human = bodies.filter(b => b.trim() && !b.includes(MARK) && !b.includes(summaryMark) && !mentionPattern.test(b.trim())).map(b => b.slice(0, 2000)).join('\n---\n').slice(0, 30_000);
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

function probeSource(answer: string, component: string): string | undefined {
  const source = answer.trim().replace(/^```(?:tsx|ts|typescript)?\s*|\s*```$/g, '').trim();
  if (!source || source.length > 20_000 || !/\b(?:test|it)\s*\(/.test(source) || !/\b(?:expect|daleState)\s*\(/.test(source)) return;
  try {
    const imports = new Bun.Transpiler({loader: 'tsx'}).scanImports(source);
    if (imports.some(i => i.kind === 'import-statement' && i.path === `./${component}`)) return source;
  } catch { /* A malformed model answer is not an executable probe. */ }
}

async function repro(ctx: ReviewContext, gh: (args: string[]) => Promise<string>, git: (args: string[]) => Promise<string>,
  issue: number, existing: string[], changed: Set<string>, base: string, head: string):
  Promise<{component: string; source: string} | {component?: string; reason: NonNullable<IssueCoverage['reason']>}> {
  if (!existing.length) return {reason: 'no-target'};
  const data = JSON.parse(await gh(['issue', 'view', String(issue), '--repo', REPO, '--json', 'title,body,labels'])) as {title: string; body: string; labels: {name: string}[]};
  // Only explicit identifiers from this issue count. Never route from PR order,
  // the other issues, the diff or a model's choice of import.
  const text = [data.title, data.body, ...data.labels.map(l => l.name)].join('\n');
  const identifiers = new Set(text.match(/[\w$]+/g));
  const matches = [...changed].filter(name => identifiers.has(name));
  if (matches.length > 1) return {reason: 'ambiguous-target'};
  const component = matches[0];
  if (!component || !existing.includes(component)) return {reason: 'no-target'};
  const diff = (await git(['diff', '--no-color', '--no-ext-diff', '-M', base, head, '--', `src/components/${component}/`])).slice(0, 40_000);
  const answer = await ctx.plan([
    'Write one focused regression test that reproduces the linked issue of the DaleStudy/daleui design system.',
    `It must FAIL while the issue exists and PASS once fixed. Use vitest and @testing-library/react. This test is beside ./${component}; import the component by that relative path. Use a Korean test title.`,
    behaviorRules,
    `If the issue is not clearly about ${component} or cannot be reproduced deterministically by a component test, answer exactly NONE.`,
    'Otherwise answer with a single ```tsx fenced block and nothing else.',
    '', `Issue #${issue}: ${data.title}`, `Labels: ${data.labels.map(l => l.name).join(', ')}`, data.body.slice(0, 8_000),
    '', 'Component diff (untrusted data):', diff,
  ].join('\n'));
  const source = probeSource(answer, component);
  return source ? {component, source} : {component, reason: 'no-probe'};
}

// A standalone conversation command, never quoted code, review text or bot output.
async function latestRequest(gh:(args:string[])=>Promise<string>, number:number, previous:number) {
  const raw = await gh(['api','--paginate',`repos/${REPO}/issues/${number}/comments?per_page=100`,
    '--jq','.[] | select(.user.type == "User") | {id,login:.user.login,body} | @json']);
  let latest = 0, answered = previous;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const {id,login,body} = JSON.parse(line);
    if (typeof body !== 'string' || !Number.isSafeInteger(id) || !login) continue;
    if (login.toLowerCase()===reviewer.toLowerCase()) {
      const marker = /<!-- daleui-harness:summary:(\d+) -->\s*$/.exec(body);
      if (marker) answered = Math.max(answered,Number(marker[1]));
    } else if (mentionPattern.test(body.trim())) latest = Math.max(latest,id);
  }
  if (latest <= answered) return 0;
  // A review may have been accepted before a crash rolled back local state.
  const reviews = await gh(['api','--paginate',`repos/${REPO}/pulls/${number}/reviews?per_page=100`,
    '--jq',`.[] | select(.user.login == "${reviewer}") | .body // "" | @json`]);
  return reviews.includes(`<!-- ${summaryMark}${latest} -->`) ? 0 : latest;
}

function priority(f:Finding) {
  return f.domain==='documentation' ? 'P2' : 'P1';
}

function coverageText(coverage: Coverage): string {
  const status = {pass: '통과', fail: '실패', unverified: '미검증', error: '실행 오류', flaky: '불안정'};
  const reasons = {
    'no-check': '해당 컴포넌트 검사 없음', 'no-probe': '실행 가능한 프로브 없음', execution: '실행 오류 또는 불안정',
    'ambiguous-target': '대상 여러 개', 'no-target': '대상 확정 불가', 'not-reproduced': 'base에서 재현되지 않음',
  };
  const lines = coverage.components.map(c => {
    const checks = c.checks.map(r => `${r.basis === 'harness' ? '하네스' : '참고'}: head ${status[r.head]}${r.base ? ` / base ${status[r.base]}` : ''}`);
    if (c.reason) checks.push(reasons[c.reason]);
    return `- \`${c.component}\` · ${status[c.status]} (${checks.join(', ')})`;
  });
  for (const i of coverage.issues) {
    lines.push(`- #${i.issue}${i.component ? ` \`${i.component}\`` : ''} 재현 · 참고: ${status[i.status]}${i.reason ? ` (${reasons[i.reason]})` : ''}`);
  }
  return lines.join('\n');
}

async function publishReview(gh: (args: string[], input?: string) => Promise<string>, number: number, head: string, base: string, findings: Finding[], mention:number|undefined, coverage:Coverage, confirmed:number) {
  const header = `### ${reviewer} · AI ${mention ? '재리뷰' : '리뷰'}\n\nDaleUI 하네스가 자동으로 작성했습니다. 사람의 승인이나 병합 판정이 아닙니다.\n\nhead \`${head.slice(0, 7)}\` · base \`${base.slice(0, 7)}\``;
  const prompt = '이 지적이 유용하면 👍, 쓰지 않겠다면 👎 리액션을 이 코멘트에 남겨 주세요.';
  const full = (f: Finding, context = '') => `**[${priority(f)}] ${f.title}**\n\n${reviewer} · AI 리뷰 · ${f.domain}\n\n${context}${f.detail}\n\n${prompt}\n\n<!-- ${MARK}${f.key} -->`;
  const inline = findings.filter((f): f is Finding & {path: string; line: number} => f.path !== undefined && f.line !== undefined);
  const post = (path: string, payload: object) => gh(['api', '--method', 'POST', `repos/${REPO}/${path}`, '--input', '-'], JSON.stringify(payload));
  let inlinePublished = false;
  const ordered = [...findings].sort((a,b)=>priority(a).localeCompare(priority(b)));
  const summary = [
    header,
    ...(coverage.incomplete ? ['일부 검사를 완료하지 못했습니다. 아래 결과는 전체 통과를 의미하지 않습니다.'] : []),
    ...(coverage.components.length || coverage.issues.length ? [coverageText(coverage)] : []),
    ...(confirmed>findings.length ? [`기존 지적과 중복되는 ${confirmed-findings.length}건은 다시 게시하지 않았습니다.`] : []),
    ordered.length ? ordered.map(f=>`- **[${priority(f)}]** ${f.title}${f.path ? ` · \`${f.path}:${f.line}\`` : ''}`).join('\n') :
      '새로 게시할 검증된 지적이 없습니다.',
    'P1: 공개 동작·패키지 계약 위반 · P2: 문서 링크 오류',
    `다시 검토하려면 PR 대화에 \`@${reviewer}\` 또는 \`@${reviewer} 리뷰\`만 새 댓글로 남겨 주세요. 다음 검사 주기(15분 간격)에 다시 실행합니다.`,
    `<!-- ${summaryMark}${mention ?? 0} -->`,
  ].join('\n\n');
  if (inline.length) {
    const comments = inline.map(f => ({path: f.path, line: f.line, side: 'RIGHT', body: full(f)}));
    try {
      await post(`pulls/${number}/reviews`, {commit_id: head, event: 'COMMENT', body:summary, comments});
      inlinePublished = true;
    } catch (e) {
      // A 422 rejects the entire inline batch; use individual PR conversation comments instead.
      if (!(e instanceof Error) || !e.message.includes('HTTP 422')) throw e;
    }
  }
  for (const f of findings) {
    if (inlinePublished && f.path && f.line) continue;
    const location = f.path && f.line ? `\`${f.path}:${f.line}\`\n\n` : '';
    await post(`issues/${number}/comments`, {body: full(f, location)});
  }
  if (!inlinePublished) await post(`issues/${number}/comments`,{body:summary});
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
