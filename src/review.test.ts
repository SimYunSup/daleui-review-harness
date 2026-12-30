import {afterEach, expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {classify, parseNameStatus, review, type Exec} from './review';
import {regressions as loadRegressions, type Regression} from './regressions';
import {loadButtonDesignRecord} from './button-evidence';
import {run} from './sandbox';
import type {ReviewContext, RunOptions, RunResult} from './types';

type Status = RunResult['status'];
interface Call extends RunOptions {rev: string}
interface Review {commit_id: string; event: string; body: string; comments: {path: string; line: number; side: string; body: string}[]}

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });

function git(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {stdin: 'ignore'});
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
  return proc.stdout.toString().trim();
}

function put(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), {recursive: true});
    writeFileSync(join(dir, path), text);
  }
}

/** origin with main + refs/pull/7/head (modifies Button, adds Chip), cloned as the review checkout. */
function fixture(prFiles?: Record<string,string>, withVitest = false, baseFiles?: Record<string,string>) {
  const root = mkdtempSync(join(tmpdir(), 'daleui-review-'));
  roots.push(root);
  const origin = join(root, 'origin');
  git(root, 'init', '-q', '-b', 'main', origin);
  put(origin, {
    'package.json': '{"name":"daleui","version":"1.0.0"}\n',
    'src/index.ts': 'export * from "./components/Button/Button";\n',
    'README.md': '[intro](#intro)\n\n## Intro\n',
    'src/components/Button/Button.tsx': 'export function Button() {\n  return null;\n}\n',
    'src/components/Button/Button.test.tsx': 'test("버튼", () => {});\n',
    ...baseFiles,
  });
  if (withVitest) {
    put(origin, {'package.json': JSON.stringify({name:'daleui', version:'1.0.0', devDependencies:{
      vitest:'4.1.12', 'happy-dom':'20.10.6', '@testing-library/jest-dom':'6.9.1',
    }})});
    const install = Bun.spawnSync(['bun', 'install', '--lockfile-only', '--ignore-scripts'], {cwd:origin, timeout:60_000});
    if (install.exitCode !== 0) throw Error(install.stderr.toString());
  }
  git(origin, 'add', '.');
  git(origin, 'commit', '-q', '-m', 'base');
  const base = git(origin, 'rev-parse', 'HEAD');
  git(origin, 'checkout', '-q', '-b', 'pr');
  put(origin, prFiles ?? {
    'src/components/Button/Button.tsx': 'export function Button() {\n  return null;\n}\nexport const pressed = true;\n',
    'src/components/Chip/Chip.tsx': 'export function Chip() {\n  return null;\n}\n',
    'src/components/Chip/Chip.test.tsx': 'test("칩", () => {});\n',
  });
  git(origin, 'add', '.');
  git(origin, 'commit', '-q', '-m', 'pr');
  const head = git(origin, 'rev-parse', 'HEAD');
  git(origin, 'update-ref', 'refs/pull/7/head', head);
  git(origin, 'checkout', '-q', 'main');
  git(root, 'clone', '-q', origin, 'work');
  return {repo: join(root, 'work'), origin, base, head};
}

type Prior = string | {body: string; id?: number; login?: string; created?: string; state?: string; review?: number; node?: string};
interface Candidate {key: string; title: string}
function harness(opts: {
  repo: string; head: string; publish: boolean; decide: (call: Call, attempt: number) => Status | RunResult;
  commitStatus?: unknown; liveHead?: string; prior?: {inline?: Prior[]; conversation?: Prior[]; reviews?: Prior[]};
  threads?: {node: string; isResolved: boolean}[]; rejectInline?: boolean; issues?: number[]; regressions?: Regression[];
  critique?: (candidates: Candidate[]) => string;
}) {
  const edits: {method: string; path: string; body: string}[] = [], inline: Review['comments'] = [], critiques: string[] = [];
  const reactions:number[]=[];
  const posts: Review[] = [], conversation: string[] = [], ghCalls: string[] = [], calls: Call[] = [], reports: Record<string, unknown>[] = [];
  const exec: Exec = async (exe, args, input) => {
    if (exe === 'git') return git(args[1] ?? '.', ...args.slice(2));
    ghCalls.push(args.join(' '));
    if (args[0]==='api' && args[1]==='user') return 'whatever-thinking-ai';
    if (args[0] === 'pr' && args[1] === 'list') return JSON.stringify([{
      number: 7, title: 'Button 눌림 상태와 Chip 추가', body: '', url: 'https://example.test/pull/7', headRefOid: opts.head, baseRefName: 'main', isDraft: false,
      closingIssuesReferences: (opts.issues ?? []).map(number => ({number, repository: {name: 'daleui', owner: {login: 'DaleStudy'}}})),
    }]);
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({headRefOid: opts.liveHead ?? opts.head, state: 'OPEN', isDraft: false});
    if (args[0] === 'issue') return JSON.stringify({title: 'Button 눌림 상태 누락', body: 'aria-pressed가 없다', labels: [{name: 'bug'}]});
    if (args[0] === 'api' && args[1] === 'graphql' && input) {
      const {pullRequestReviewId:id,body}=JSON.parse(input).variables.input;
      edits.push({method:'graphql',path:id,body});
      return JSON.stringify({data:{updatePullRequestReview:{pullRequestReview:{id,body}}}});
    }
    if (args[0] === 'api' && args[1] === 'graphql') return (opts.threads ?? []).map(t => JSON.stringify(t)).join('\n');
    if (args[2] === 'PATCH') {
      edits.push({method:args[2], path:args[3], body:JSON.parse(input!).body});
      return args[3].split('/').at(-1)!;
    }
    if (args[2]==='POST' && args[3].endsWith('/reactions') && JSON.parse(input!).content==='eyes') {
      reactions.push(Number(args[3].split('/').at(-2)));
      return '';
    }
    if (args.includes('POST') && args.includes('repos/DaleStudy/daleui/pulls/7/comments')) {
      if (opts.rejectInline) throw Error('gh: diff line invalid (HTTP 422)');
      inline.push(JSON.parse(input!));
      return '{}';
    }
    if (args.includes('POST') && args.includes('repos/DaleStudy/daleui/pulls/7/reviews')) {
      if (opts.rejectInline) throw Error('gh: diff line invalid (HTTP 422)');
      posts.push(JSON.parse(input ?? '') as Review);
      return String(800+posts.length);
    }
    if (args.includes('POST') && args.includes('repos/DaleStudy/daleui/issues/7/comments')) {
      conversation.push(JSON.parse(input ?? '').body);
      return String(900+conversation.length);
    }
    if (args[0] === 'api' && args[1] === `repos/DaleStudy/daleui/commits/${opts.head}/status`) return JSON.stringify(opts.commitStatus ?? {});
    if (args[0] === 'api' && args[1] === '--paginate') {
      const bodies = args[2]?.includes('pulls/7/comments') ? opts.prior?.inline
        : args[2]?.includes('issues/7/comments') ? opts.prior?.conversation : opts.prior?.reviews;
      return (bodies ?? []).map((row, i) => JSON.stringify({
        id:100 + i, login:'whatever-thinking-ai', type:'User', created:'2026-01-01T10:00:00Z',
        ...(typeof row === 'string' ? {body:row} : row),
      })).join('\n');
    }
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const seen = new Map<string, number>();
  const ctx = (state: Record<string, unknown>): ReviewContext => ({
    repo: opts.repo, state, publish: opts.publish, ...(opts.regressions ? {regressions: opts.regressions} : {}),
    report: record => { reports.push(record); },
    plan: async prompt => {
      if (prompt.includes('Candidates (untrusted JSON):\n')) {
        critiques.push(prompt);
        const candidates: Candidate[] = JSON.parse(prompt.split('Candidates (untrusted JSON):\n')[1].split('\n')[0]);
        return opts.critique?.(candidates) ?? JSON.stringify(candidates.map(({key}) =>
          ({key, verdict:'affirm', counterargument:'테스트 환경 차이', reason:'동일한 독립 검사에서 head만 반복 실패'})));
      }
      return prompt.includes('regression test') ? '```tsx\nimport {Button} from "./Button";\ntest("재현", () => { expect(render(<Button/>).getByRole("button")).toHaveAttribute("aria-pressed"); });\n```' : '[]';
    },
    run: async (rev, options) => {
      const call = {rev, ...options};
      const id = JSON.stringify(call);
      const attempt = seen.get(id) ?? 0;
      seen.set(id, attempt + 1);
      calls.push(call);
      const result = opts.decide(call, attempt);
      return typeof result === 'string' ? {status:result, log:`${call.component ?? 'all'}@${rev.slice(0, 7)}`} : result;
    },
  });
  return {exec, ctx, posts, conversation, ghCalls, calls, reports, edits, inline, critiques, reactions};
}

const approved: Regression[] = [{component:'Button', id:'Button/pressed.test.tsx', source:'test("승인된 동작", () => {});'}];

test('PR과 브랜치가 갈라진 지점이 얕은 체크아웃 밖에 있어도 실제 공통 조상으로 검토한다', async () => {
  const {repo, origin, base, head} = fixture();
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'base branch advances');
  const shallow = join(dirname(repo), 'shallow');
  git(origin, 'clone', '-q', '--depth', '1', pathToFileURL(origin).href, shallow);
  const h = harness({repo:shallow, head, publish:false, decide:()=> 'pass'});
  expect(await review(h.ctx({}), h.exec)).toMatchObject({reviewed:1, skipped:0, published:0});
  expect(h.reports.at(-1)).toMatchObject({base, head});
});

test('재현 가능한 회귀는 COMMENT 리뷰 하나와 변경 라인 코멘트로 게시하고, 이전 리뷰와 중복되면 다시 게시하지 않는다', async () => {
  const {repo, base, head} = fixture();
  const decide = (call: Call): Status =>
    call.independent && call.rev === head ? 'fail' : 'pass';
  const h = harness({repo, head, publish: true, issues: [12], decide, regressions:approved});
  const state: Record<string, unknown> = {};
  expect(await review(h.ctx(state), h.exec)).toMatchObject({open: 1, reviewed: 1, skipped: 0, findings: 1, published: 1,
    coverage: [{pr:7, incomplete:true, issues:[{issue:12, component:'Button', status:'unverified', reason:'not-reproduced'}]}]});

  expect(h.posts).toHaveLength(1);
  const [posted] = h.posts;
  expect(posted?.event).toBe('COMMENT');
  expect(posted?.commit_id).toBe(head);
  expect(posted?.body).toContain('whatever-thinking-ai · AI 리뷰');
  expect(posted?.body).toContain('@whatever-thinking-ai 리뷰');
  expect(posted?.comments[0]?.body).toContain('alt="P1" src="https://img.shields.io/badge/P1-orange?style=flat"');
  expect(posted?.comments[0]?.body).toContain('AI 리뷰');
  expect(posted?.comments.map(c => [c.path, c.line, c.side])).toEqual([['src/components/Button/Button.tsx', 4, 'RIGHT']]);
  expect(posted?.comments[0]?.body).toContain('👍');
  expect(posted?.comments[0]?.body).toContain('👎');
  for (const body of [posted?.body, posted?.comments[0]?.body]) {
    expect(body).toContain('수정 후에는 “수정했습니다” 답글 대신 Resolve conversation으로 스레드를 닫아 주세요.');
  }
  expect(h.conversation).toEqual([]);
  expect(h.reports.at(-1)?.kinds).toEqual(['new-component', 'fix']);
  // New component: head only, never compared against base.
  expect(h.calls.filter(c => c.component === 'Chip').map(c => c.rev)).toEqual([head]);
  expect(h.calls.filter(c => c.component === 'Button' && c.source === undefined).map(c => c.rev)).toEqual([head]);
  expect(h.calls.filter(c => c.independent).map(c => c.rev)).toEqual([head, head, base, base]);
  expect(h.calls.filter(c => c.source !== undefined && !c.independent).map(c => c.rev)).toEqual([head, base]);
  expect(posted?.body).toContain('base에서 재현되지 않음');

  const runs = h.calls.length;
  expect(await review(h.ctx(state), h.exec)).toMatchObject({reviewed: 0, skipped: 1, published: 0});
  expect(h.calls).toHaveLength(runs);

  const again = harness({repo, head, publish: true, issues: [12], prior: {inline: [posted!.comments[0]!.body]}, decide, regressions:approved});
  expect(await review(again.ctx({}), again.exec)).toMatchObject({findings: 0, published: 1});
  expect(again.posts).toHaveLength(0);
  expect(again.conversation[0]).toContain('검사 실패 지속');
  expect(again.conversation[0]).not.toContain('LGTM');
});

test('반박 검증은 등록 검사·변경점·양쪽 실행 근거와 이전 논의를 보고 명시적으로 확인한 지적만 게시한다', async () => {
  const {repo, head} = fixture();
  const h = harness({repo, head, publish:true, regressions:[...approved, {component:'Chip', id:'Chip/label.test.tsx', source:'test("레이블", () => {});'}],
    prior:{conversation:[{login:'author', body:'Chip은 표시 전용입니다.'}]},
    decide:call => call.independent && call.rev === head ? {status:'fail', log:'expected pressed, received undefined'} : {status:'pass', log:'pressed passed'},
    critique: candidates => JSON.stringify(candidates.map(({key, title}) => ({
      key, verdict:title.startsWith('Chip') ? 'suppress' : 'affirm', counterargument:'의도적 동작 변경 가능성', reason:'Chip의 표시 계약만 변경됨',
    }))),
  });
  expect(await review(h.ctx({}), h.exec)).toMatchObject({findings:1, published:1});
  for (const text of ['승인된 동작', 'export const pressed = true', 'expected pressed, received undefined', 'pressed passed', 'Chip은 표시 전용입니다.']) {
    expect(h.critiques[0]).toContain(text);
  }
  expect(h.posts[0].comments.map(c => c.path)).toEqual(['src/components/Button/Button.tsx']);
  expect(h.posts[0].body).not.toContain('Chip/label.test.tsx');
  expect(h.reports[0]).toMatchObject({critic:[{verdict:'affirm'}, {verdict:'suppress'}]});
});

test('반박 검증의 누락·중복·알 수 없는 키·빈 근거·잘못된 JSON은 멘션 응답도 게시하지 않는다', async () => {
  const {repo, head} = fixture();
  const opts = {repo, head, publish:true, regressions:approved, decide:(call: Call):Status => call.independent && call.rev === head ? 'fail' : 'pass',
    prior:{conversation:[{login:'author', id:41, body:'@whatever-thinking-ai'}]}};
  const state = {};
  for (const bad of ['missing', 'duplicate', 'unknown', 'empty', 'invalid']) {
    const h = harness({...opts, critique: ([{key}]) => {
      const v = {key, verdict:'affirm', counterargument:'환경 차이', reason:'대조군 통과'};
      if (bad === 'invalid') return 'yes';
      return JSON.stringify(bad === 'missing' ? [] : bad === 'duplicate' ? [v, v] :
        [bad === 'unknown' ? {...v, key:'unknown'} : {...v, reason:' '}]);
    }});
    expect(await review(h.ctx(state), h.exec)).toMatchObject({published:0});
    expect(h.reports[0]?.outcome).toBe('error');
    expect(h.reactions).toEqual([41]);
    expect(h.conversation).toEqual([]);
    expect(h.posts).toEqual([]);
  }
  const valid = harness(opts);
  expect(await review(valid.ctx(state), valid.exec)).toMatchObject({findings:1, published:1});
  expect(valid.posts[0].body).toContain('<!-- daleui-harness:summary:41 -->');
  expect(valid.conversation).toHaveLength(1);
  expect(valid.conversation[0]).toContain('/pull/7#pullrequestreview-801');
  expect(valid.conversation[0]).toContain('새 지적 1건');
}, 30_000);

test('첫 리뷰 본문에서 검사 누락·불완전·수정·재발을 추적하고 사람의 Resolve와 구별한다', async () => {
  const {repo, head, origin} = fixture();
  const state = {};
  const h = harness({repo, head, publish:true, regressions:approved, decide:c => c.independent && c.rev === head ? 'fail' : 'pass'});
  await review(h.ctx(state), h.exec);
  const initial = h.posts[0];
  let body = initial.body;
  git(origin, 'checkout', '-q', 'pr');
  let requestId = 100;
  for (const stage of ['dismissed', 'missing', 'incomplete', 'changed-test', 'fixed', 'reintroduced']) {
    put(origin, {'src/components/Button/Button.tsx':`export const Button = () => "${stage}";\n`});
    git(origin, 'commit', '-qam', stage);
    const next = git(origin, 'rev-parse', 'HEAD');
    git(origin, 'update-ref', 'refs/pull/7/head', next);
    const current = harness({repo, head:next, publish:true,
      regressions:stage === 'missing' ? [] : stage === 'changed-test' ? [{...approved[0], source:'test("다른 계약", () => {});'}] : approved,
      prior:{
        reviews:[{id:51, node:'first-review',body, created:'2026-01-01T08:00:00Z', state:stage === 'dismissed' ? 'DISMISSED' : 'COMMENTED'}],
        conversation:[{login:'author', body, created:'2026-01-01T07:00:00Z'}, {id:99, body:initial.body},
          {login:'author',id:++requestId,body:'@whatever-thinking-ai 리뷰'}],
        inline:[{body:initial.comments[0].body, review:51, node:'button-thread'}],
      },
      threads:[{node:'button-thread', isResolved:true}],
      decide:c => stage === 'incomplete' && c.component === 'Chip' ? 'error'
        : (stage === 'dismissed' || stage === 'reintroduced') && c.independent && c.rev === next ? 'fail' : 'pass',
    });
    // Even after state loss the previous verified result is recoverable from the bot summary.
    expect(await review(current.ctx(stage === 'reintroduced' ? {} : state), current.exec)).toMatchObject({findings:0, published:1});
    expect(current.edits).toMatchObject([{method:'graphql', path:'first-review'}]);
    body = current.edits[0].body;
    expect(body).toContain(stage === 'dismissed' ? '리뷰 기각' : '스레드 Resolve 완료');
    expect(body).toContain(stage === 'dismissed' ? '**검사 실패 지속**' :
      stage === 'fixed' ? '**수정 확인**' : stage === 'reintroduced' ? '**재발**' : '**미검증**');
    expect(body.includes('LGTM')).toBe(stage === 'fixed');
    expect(current.critiques).toHaveLength(stage === 'reintroduced' ? 1 : 0);
    expect(current.conversation).toHaveLength(1);
    expect(current.conversation[0]).toContain('/pull/7#pullrequestreview-51');
    expect(current.conversation[0]).not.toContain('LGTM');
    expect(current.posts).toEqual([]);
  }
}, 30_000);

test('첫 대화 요약만 갱신하고 새 인라인만 달며 오래된 멘션·다른 계정의 표식을 신뢰하지 않는다', async () => {
  const {repo, head} = fixture();
  const summary = '<!-- daleui-harness:summary:7 -->';
  const prior = {
    conversation:[
      {id:20, body:summary, created:'2026-01-01T07:00:00Z'},
      {id:21, login:'author', body:'@whatever-thinking-ai'},
      {id:22, login:'author', body:'<!-- daleui-harness:summary:21 -->', created:'2026-01-01T06:00:00Z'},
    ],
    reviews:[{id:19, body:summary}],
  };
  const opts = {repo, head, publish:true, regressions:approved, prior,
    decide:(c: Call): Status => c.independent && c.rev === head ? 'fail' : 'pass'};
  const h = harness(opts);
  expect(await review(h.ctx({}), h.exec)).toMatchObject({published:1, findings:1});
  expect(h.inline.map(c => c.path)).toEqual(['src/components/Button/Button.tsx']);
  expect(h.edits).toMatchObject([{method:'PATCH', path:'repos/DaleStudy/daleui/issues/comments/20'}]);
  expect(h.edits[0].body).toContain('<!-- daleui-harness:summary:21 -->');
  expect(h.posts).toEqual([]);
  expect(h.reactions).toEqual([21]);
  expect(h.conversation).toHaveLength(1);
  expect(h.conversation[0]).toContain('/pull/7#issuecomment-20');
  expect(h.conversation[0]).toContain('새 지적 1건');
  prior.conversation[0].body = h.edits[0].body;
  prior.conversation.push({id:24,login:'whatever-thinking-ai',body:h.conversation[0]});
  const retry = harness({...opts, prior:{...prior, inline:[h.inline[0].body]}});
  expect(await review(retry.ctx({}), retry.exec)).toMatchObject({published:0, findings:0});
  expect(retry.ghCalls.some(c => c.includes('--method'))).toBe(false);
  prior.conversation.push({id:23, login:'author', body:'@whatever-thinking-ai'});
  const moved = harness({...opts, liveHead:'a'.repeat(40)});
  expect(await review(moved.ctx({}), moved.exec)).toMatchObject({published:0});
  expect(moved.reports.at(-1)?.outcome).toBe('unstable');
  expect(moved.reactions).toEqual([23]);
  expect(moved.conversation).toEqual([]);
  expect(moved.edits).toEqual([]);
});

test('다른 컴포넌트·전체 테스트가 통과해도 누락된 컴포넌트와 생성 불가 프로브는 미검증으로 남기며 반복하지 않는다', async () => {
  const {repo, head} = fixture({
    'src/components/Chip/Chip.tsx': 'export const Chip = () => 1;',
    'src/components/Chip/Chip.test.tsx': 'test("표시", () => {});',
    'src/components/Hint/internal/value.ts': 'export const value = 2;',
    'src/components/Badge/Badge.tsx': 'export const Badge = () => 1;',
    'src/index.ts': 'export const version = 2;',
  }, false, {
    'src/components/Chip/Chip.tsx': 'export const Chip = () => 0;',
    'src/components/Hint/internal/value.ts': 'export const value = 1;',
  });
  const h = harness({repo, head, publish:true, decide:() => 'pass'});
  const state = {};
  const ctx = {...h.ctx(state), plan: async () => 'NONE'};
  const summary = await review(ctx, h.exec);
  expect(summary.coverage).toMatchObject([{pr:7, incomplete:true, components:[
    {component:'Badge', status:'unverified', reason:'no-probe', checks:[]},
    {component:'Chip', status:'pass', checks:[{basis:'reference', head:'pass'}]},
    {component:'Hint', status:'unverified', reason:'no-check', checks:[]},
  ]}]);
  expect(h.reports.at(-1)).toMatchObject({outcome:'published', checks:[{id:'existing:all'}, {component:'Chip'}]});
  expect(h.conversation).toHaveLength(1);
  expect(h.conversation[0]).not.toContain('LGTM');
  expect(h.posts).toEqual([]);
  expect(await review(ctx, h.exec)).toMatchObject({reviewed:0, skipped:1});
  expect(h.conversation[0]).toContain('`Hint` · 미검증');
  expect(h.conversation[0]).toContain('`Chip` · 통과 (참고: head 통과)');
  expect(h.conversation[0]).toContain('`Badge` · 미검증');
  const mention: Exec = async (exe, args, input) => args[2]?.endsWith('issues/7/comments?per_page=100')
    ? [JSON.stringify({id:41, login:'whatever-thinking-ai', type:'User', body:h.conversation[0]}),
       JSON.stringify({id:42, login:'author', type:'User', body:'@whatever-thinking-ai'})].join('\n')
    : h.exec(exe, args, input);
  expect(await review(ctx, mention)).toMatchObject({reviewed:1, published:1, findings:0});
  expect(h.edits[0].body).toContain('`Hint` · 미검증');
  expect(h.edits[0].body).not.toContain('LGTM');
  expect(await review(ctx, mention)).toMatchObject({reviewed:0});
});

test('연결 이슈마다 식별자가 일치하는 변경만 재현하고 모호하거나 다른 대상을 import한 경우는 미검증이다', async () => {
  const {repo, head, base} = fixture({
    'src/components/Chip/Chip.tsx': 'export const Chip = () => 1;',
    'src/components/ChipGroup/ChipGroup.tsx': 'export const ChipGroup = () => 1;',
  }, false, {
    'src/components/Chip/Chip.tsx': 'export const Chip = () => 0;',
    'src/components/ChipGroup/ChipGroup.tsx': 'export const ChipGroup = () => 0;',
  });
  const observed = [{stage:'initial' as const, label:'선택', actual:false, expected:false}, {stage:'input' as const, label:'클릭'}];
  const h = harness({repo, head, publish:true, issues:[21,22,23,24,25], decide: call =>
    call.rev === base ? {status:'fail', log:'expected selected', observations:observed} : {status:'pass', log:'ok'}});
  const ctx = h.ctx({});
  const titles = ['ChipGroup에서 선택 누락', '선택 불가', 'Chip + ChipGroup', 'ChipGroupItem', 'ChipGroup을 잘못 가져옴'];
  const exec: Exec = async (exe, args, input) => args[0] === 'issue' ? JSON.stringify({
    title:titles[Number(args[2])-21], body:'', labels:args[2] === '22' ? [{name:'component:Chip'}] : [],
  }) : h.exec(exe, args, input);
  const prompts: string[] = [];
  ctx.plan = async prompt => {
    prompts.push(prompt);
    const name = prompt.includes('Issue #21') ? 'ChipGroup' : 'Chip';
    return `import {${name}} from \"./${name}\";\ntest('선택', () => expect(render(<${name}/>).getByRole('option')).toHaveAttribute('aria-selected'));`;
  };
  const summary = await review(ctx, exec);
  expect(summary).toMatchObject({findings:0, published:1, coverage:[{incomplete:true, issues:[
    {issue:21, component:'ChipGroup', status:'pass'},
    {issue:22, component:'Chip', status:'pass'},
    {issue:23, status:'unverified', reason:'ambiguous-target'},
    {issue:24, status:'unverified', reason:'no-target'},
    {issue:25, component:'ChipGroup', status:'unverified', reason:'no-probe'},
  ]}]});
  expect(prompts).toHaveLength(3);
  expect(prompts[0]).toContain('beside ./ChipGroup;');
  expect(prompts[0]).not.toContain('src/components/Chip/Chip.tsx');
  expect(h.calls.map(c => [c.component,c.rev])).toEqual([
    ['ChipGroup',head], ['ChipGroup',base], ['ChipGroup',base], ['Chip',head], ['Chip',base], ['Chip',base],
  ]);
  expect(h.conversation[0]).toContain('대상 여러 개');
  expect(h.conversation[0]).not.toContain('LGTM');
  expect(h.reports.at(-1)).toMatchObject({outcome:'published', checks:[
    {id:'repro:21', basis:'reference', observations:[[]], baseObservations:[observed, observed]},
    {id:'repro:22', basis:'reference'},
  ]});
});

test('지적 없이 끝난 PR도 새 커밋과 읽기 모드 전환으로 재리뷰하지 않고 새 요청만 처리한다', async()=>{
  const {repo,origin,head}=fixture();
  const state={};
  const opts={repo,head,publish:true,decide:():Status=>'pass'};
  const first=harness(opts);
  expect(await review(first.ctx(state),first.exec)).toMatchObject({reviewed:1,findings:0,published:1});
  expect(first.posts).toEqual([]);
  expect(first.conversation).toHaveLength(1);
  const [body] = first.conversation;
  expect(body).toContain('LGTM');
  expect(body).toContain('`Button`의 화면이 시안과 일치하는지는 직접 확인');
  expect(body).toContain('<!-- daleui-harness:summary:0 -->');
  expect(body).not.toContain('Resolve conversation');
  const recovered=harness({...opts,prior:{conversation:[body]}});
  expect(await review(recovered.ctx({}),recovered.exec)).toMatchObject({reviewed:0,published:0});
  git(origin,'checkout','-q','pr');
  put(origin,{'src/components/Button/Button.tsx':'export const Button = () => null;\n'});
  git(origin,'commit','-qam','next');
  const next=git(origin,'rev-parse','HEAD');
  git(origin,'update-ref','refs/pull/7/head',next);
  const later=harness({...opts,head:next});
  expect(await review(later.ctx(state),later.exec)).toMatchObject({reviewed:0,published:0});
  expect(later.calls).toHaveLength(0);
  expect(await review({...later.ctx(state),publish:false},later.exec)).toMatchObject({reviewed:1});
  expect(await review(later.ctx(state),later.exec)).toMatchObject({reviewed:0});
  const requested=harness({...opts,head:next,prior:{conversation:[{id:24,body},{id:25,login:'author',body:'@whatever-thinking-ai 리뷰'}]}});
  expect(await review(requested.ctx(state),requested.exec)).toMatchObject({reviewed:1,published:1});
  expect(requested.edits).toMatchObject([{method:'PATCH',path:'repos/DaleStudy/daleui/issues/comments/24'}]);
  expect(requested.edits[0].body).toContain(`head \`${next.slice(0,7)}\``);
  expect(requested.edits[0].body).toContain('LGTM');
  expect(requested.reactions).toEqual([25]);
  expect(requested.conversation).toHaveLength(1);
  expect(requested.conversation[0]).toContain('새로 남길 지적이 없습니다.');
  expect(requested.conversation[0]).toContain('/pull/7#issuecomment-24');
  expect(requested.conversation[0]).toContain('/pull/7#issuecomment-25');
  expect(await review(requested.ctx(state),requested.exec)).toMatchObject({reviewed:0,published:0});
  expect(requested.conversation).toHaveLength(1);
},30_000);

test('로컬 상태가 없어도 이전 커밋의 봇 요약이 있으면 검사와 게시를 모두 생략한다',async()=>{
  for (const kind of ['reviews','conversation']) {
    const h=harness({repo:'unused',head:'b'.repeat(40),publish:true,decide:()=> 'fail',
      prior:{[kind]:['head `aaaaaaa`\n<!-- daleui-harness:summary:0 -->']}});
    expect(await review(h.ctx({}),h.exec)).toMatchObject({reviewed:0,published:0});
    expect(h.calls).toHaveLength(0);
    expect(h.ghCalls.some(c=>c.includes('--method'))).toBe(false);
  }
});

test('실행이 계속 깨져도 같은 head는 한 번만 자동 재시도한다', async () => {
  const {repo, head} = fixture({'src/components/Chip/Chip.tsx':'export const Chip = () => 1;', 'src/components/Chip/Chip.test.tsx':'test("칩", () => {});'});
  const h = harness({repo, head, publish:true, decide:() => 'error'});
  const ctx = h.ctx({});
  expect(await review(ctx, h.exec)).toMatchObject({reviewed:1, published:0, coverage:[{incomplete:true, components:[{component:'Chip', status:'unverified', reason:'execution'}]}]});
  expect(h.conversation).toEqual([]);
  const moved=harness({repo,head:'a'.repeat(40),publish:true,decide:()=> 'pass'});
  expect(await review(moved.ctx(structuredClone(ctx.state)),moved.exec)).toMatchObject({reviewed:0,published:0,skipped:1});
  expect(moved.reports).toEqual([]);
  expect(await review(ctx, h.exec)).toMatchObject({reviewed:1,published:1});
  expect(await review(ctx, h.exec)).toMatchObject({reviewed:0});
  expect(h.posts).toEqual([]);
  expect(h.conversation).toHaveLength(1);
  expect(h.conversation[0]).toContain('실행 오류');
  expect(h.conversation[0]).not.toContain('LGTM');
});

test('첫 실행 오류가 재시도에서 해소되면 최신 head에만 LGTM을 한 번 게시한다', async () => {
  const {repo, head} = fixture({'README.md':'# 컴포넌트\n'});
  const state = {};
  const h = harness({repo, head, publish:true, decide:(_, attempt) => attempt ? 'pass' : 'error'});
  expect(await review(h.ctx(state), h.exec)).toMatchObject({published:0});
  const moved = harness({repo, head, publish:true, liveHead:'a'.repeat(40), decide:() => 'pass'});
  expect(await review(moved.ctx(state), moved.exec)).toMatchObject({published:0});
  expect(moved.conversation).toEqual([]);
  expect(await review(h.ctx(state), h.exec)).toMatchObject({published:1});
  expect(await review(h.ctx(state), h.exec)).toMatchObject({reviewed:0});
  expect(h.conversation).toHaveLength(1);
  expect(h.conversation[0]).toContain('LGTM');
});

test('라인이 없는 지적만 개별 PR 대화 코멘트로 게시한다', async () => {
  const {repo, head} = fixture({
    'src/index.ts': 'export const x = 1;\n',
    'src/components/Button/Button.tsx': 'export const Button = () => 1;\n',
    'README.md': '[intro](#intro)\n',
  });
  const h = harness({repo, head, publish:true, regressions:approved, decide:call => call.rev === head ? 'fail' : 'pass'});
  expect(await review(h.ctx({}), h.exec)).toMatchObject({findings:2, published:1});
  expect(h.posts[0]?.comments.map(c => c.path)).toEqual(['src/components/Button/Button.tsx']);
  expect(h.conversation).toHaveLength(1);
  expect(h.conversation[0]).toContain('변경 문서의 로컬 링크 검사');
  expect(h.conversation[0]).toContain('alt="P2"');
  expect(h.posts[0]?.body).toContain('alt="P2"');
  expect(h.conversation[0]).toContain('👎');
  const marker = h.conversation[0]!.slice(h.conversation[0]!.lastIndexOf('<!--'));
  expect(h.posts[0]?.body).not.toContain(marker);
});

test('422 뒤 일부 지적만 게시되면 재실행은 아직 없는 코멘트만 게시한다', async () => {
  const {repo, head} = fixture();
  const opts = {repo, head, publish:true, rejectInline:true, regressions:[
    {component:'Chip', id:'Chip/label.test.tsx', source:'test("칩 레이블", () => {});'}, ...approved,
  ], decide:(call: Call): Status => call.rev === head ? 'fail' : 'pass'};
  const h = harness(opts);
  const state = {};
  await review(h.ctx(state), async (exe, args, input) => {
    if (args.includes('POST') && h.conversation.length === 1) throw Error('HTTP 503');
    return h.exec(exe, args, input);
  });
  expect(h.reports.at(-1)?.outcome).toBe('error');
  expect(h.conversation).toHaveLength(1);
  expect(h.conversation[0]).toContain('Chip 회귀 케이스');
  const retry = harness({...opts, prior:{conversation:h.conversation}});
  expect(await review(retry.ctx(state), retry.exec)).toMatchObject({findings:1, published:1});
  expect(retry.conversation).toHaveLength(2);
  expect(retry.conversation[1]).toContain('@whatever-thinking-ai 리뷰');
  expect(retry.conversation[0]).toContain('Button 회귀 케이스');
  expect(retry.conversation[0]).toContain('👍');
});

test('원인이 달라지는 실패와 모델이 만든 이슈 재현은 게시하지 않는다', async () => {
  const {repo, head} = fixture();
  const h = harness({repo, head, publish: true, issues: [12], regressions:approved, decide: (call, attempt) => {
    if (call.component === 'Chip') return 'error';
    if (call.independent) return {status:'fail', failureId:attempt ? 'expected disabled attribute' : 'radio role not found',
      log:attempt ? 'fail: expected disabled attribute' : 'fail: radio role not found'};
    return call.source ? 'fail' : 'pass';
  }});
  const state: Record<string, unknown> = {};
  expect(await review(h.ctx(state), h.exec)).toMatchObject({findings:0, published:0});
  expect(h.reports.at(-1)?.checks).toMatchObject([
    {id:'component:Chip', head:'error'}, {id:'existing:Button', head:'pass'},
    {id:'repro:12', basis:'reference', head:'fail', base:'fail'},
    {id:'regression:Button/pressed.test.tsx', head:'flaky', evidence:['fail: radio role not found', 'fail: expected disabled attribute']},
  ]);
  expect(h.posts).toHaveLength(0);

  const preexisting = harness({repo, head, publish: true, regressions:approved, decide: call => call.component === 'Button' ? 'fail' : 'pass'});
  expect(await review(preexisting.ctx({}), preexisting.exec)).toMatchObject({findings: 0, published: 1});
  expect(preexisting.posts).toHaveLength(0);
  expect(preexisting.conversation[0]).toContain('실패한 검사');
  expect(preexisting.conversation[0]).not.toContain('LGTM');
});

test('publish가 없거나 head가 바뀌면 쓰기 요청을 보내지 않고, 바뀐 head는 다음 실행에서 다시 검사한다', async () => {
  const {repo, head} = fixture();
  const decide = (call: Call): Status => call.component === 'Button' && call.rev === head ? 'fail' : 'pass';
  const regressions = [{component: 'Button', id: 'Button/pressed.test.tsx', source: 'test("눌림", () => {});'}];
  const dry = harness({repo, head, publish: false, decide, regressions});
  const state: Record<string, unknown> = {};
  expect(await review(dry.ctx(state), dry.exec)).toMatchObject({findings: 1, published: 0});
  expect(dry.ghCalls.filter(a => a.includes('POST') || a.startsWith('pr view'))).toEqual([]);
  expect(dry.reports.at(-1)).toMatchObject({outcome: 'dry-run', checks: [{id: 'component:Chip'}, {id: 'existing:Button'}, {id: 'regression:Button/pressed.test.tsx', head: 'fail', base: 'pass'}]});

  const moved = harness({repo, head, publish: true, liveHead: 'f'.repeat(40), decide, regressions});
  expect(await review(moved.ctx(state), moved.exec)).toMatchObject({findings: 1, published: 0});
  expect(moved.posts).toHaveLength(0);
  expect(moved.reports.at(-1)?.outcome).toBe('unstable');
  expect(await review(moved.ctx(state), moved.exec)).toMatchObject({reviewed: 1});
});

test('다른 계정은 게시하지 않고 새 대화 멘션만 같은 head를 한 번 다시 검토한다',async()=>{
  const {repo,head}=fixture();
  const h=harness({repo,head,publish:true,decide:()=> 'pass'});
  const state={};
  await expect(review(h.ctx(state),(exe,args,input)=>args[1]==='user'?Promise.resolve('SimYunSup'):h.exec(exe,args,input))).rejects.toThrow('whatever-thinking-ai');
  expect(h.calls).toHaveLength(0);
  const messages=[
    {id:1,login:'whatever-thinking-ai',body:'@whatever-thinking-ai'},
    {id:2,login:'author',body:'> @whatever-thinking-ai 리뷰'},
    {id:3,login:'author',body:'@whatever-thinking-ai-other'},
    {id:4,login:'author',body:'@SimYunSup 리뷰'},
  ];
  const exec:Exec=async(exe,args,input)=>args[2]?.endsWith('issues/7/comments?per_page=100')
    ? messages.map(m=>JSON.stringify({...m, type:'User'})).join('\n') : h.exec(exe,args,input);
  await review(h.ctx(state),exec);
  expect(h.conversation[0]).toContain('AI 리뷰');
  expect(h.conversation[0]).toContain('<!-- daleui-harness:summary:0 -->');
  const summary = {id:5,login:'whatever-thinking-ai',body:h.conversation[0]};
  messages.push(summary, {id:6,login:'SimYunSup',body:'@Whatever-Thinking-AI 리뷰'});
  expect(await review(h.ctx(state),exec)).toMatchObject({reviewed:1,published:1,findings:0});
  expect(h.edits[0].body).toContain('AI 재리뷰');
  expect(h.edits[0].body).toContain('LGTM');
  expect(await review(h.ctx(state),exec)).toMatchObject({reviewed:0,published:0});
  summary.body = h.edits[0].body;
  messages.push({id:8,login:'whatever-thinking-ai',body:h.conversation[1]});
  expect(await review(h.ctx({}),exec)).toMatchObject({published:0});
  messages.push({id:7,login:'author',body:'@whatever-thinking-ai'});
  expect(await review(h.ctx(state),exec)).toMatchObject({reviewed:1,published:1});
  expect(h.edits[1]).toMatchObject({method:'PATCH', path:'repos/DaleStudy/daleui/issues/comments/5'});
  expect(h.reactions).toEqual([6,7]);
  expect(h.conversation).toHaveLength(3);
  expect(h.conversation[1]).toContain('review-complete:6');
  expect(h.conversation[2]).toContain('review-complete:7');
});

test('단일 PR 호출은 현재 명령을 다시 확인하고 다른 PR의 상태나 전체 점검과 중복되지 않는다',async()=>{
  const {repo,head}=fixture();
  const comments:Prior[]=[];
  const h=harness({repo,head,publish:true,decide:()=> 'pass',prior:{conversation:comments}});
  const state={prs:{11:{head:'other',publish:true,mention:12}}};
  const ctx={...h.ctx(state),mentionedPr:7};
  const pr={number:7,title:'Button',headRefOid:head,baseRefName:'main',isDraft:false,state:'OPEN',closingIssuesReferences:[]};
  const exec:Exec=async(exe,args,input)=>{
    if(exe==='gh' && args[1]==='view' && args.at(-1)?.includes('baseRefName')) {
      expect(args[2]).toBe('7');
      return JSON.stringify(pr);
    }
    return h.exec(exe,args,input);
  };
  expect(await review(ctx,exec)).toMatchObject({reviewed:0});
  comments.push({id:22,login:'author',body:'@whatever-thinking-ai 리뷰'});
  pr.isDraft=true;
  expect(await review(ctx,exec)).toMatchObject({reviewed:0});
  pr.isDraft=false;
  pr.state='CLOSED';
  expect(await review(ctx,exec)).toMatchObject({reviewed:0});
  expect(h.reactions).toEqual([]);
  pr.state='OPEN';
  expect(await review(ctx,exec)).toMatchObject({reviewed:1,published:1});
  expect(await review(ctx,exec)).toMatchObject({reviewed:0});
  expect(h.ghCalls.some(call=>call.startsWith('pr list'))).toBe(false);
  expect(state.prs[11]).toEqual({head:'other',publish:true,mention:12});
  expect(await review(h.ctx(state),exec)).toMatchObject({reviewed:0});
  expect(h.reactions).toEqual([22]);
  expect(h.conversation.filter(body=>body.includes('review-complete:22'))).toHaveLength(1);
});

test('코드 리뷰 완료 게시 실패는 기존 검증·요약을 재실행하지 않고 해당 요청 알림만 복구한다',async()=>{
  const {repo,head}=fixture();
  const comments=[
    {id:19,login:'whatever-thinking-ai',body:'<!-- daleui-harness:summary:0 -->'},
    {id:20,login:'author',body:'@whatever-thinking-ai 리뷰'},
    {id:21,login:'author',body:'<!-- daleui-harness:review-complete:20 -->'},
  ];
  const opts={repo,head,publish:true,prior:{conversation:comments},decide:():Status=>'pass'};
  const first=harness(opts);
  const state={};
  await review(first.ctx(state),async(exe,args,input)=>{
    if(args[2]==='POST' && args[3].endsWith('/issues/7/comments')) throw Error('notification failed');
    return first.exec(exe,args,input);
  });
  expect(first.reports.at(-1)?.error).toContain('notification failed');
  comments[0].body=first.edits[0].body;
  const retry=harness(opts);
  await review(retry.ctx(state),retry.exec);
  expect(retry.calls).toHaveLength(0);
  expect(retry.edits).toHaveLength(0);
  expect(retry.conversation).toHaveLength(1);
  expect(retry.conversation[0]).toContain('/pull/7#issuecomment-19');
  expect(retry.conversation[0]).toContain('review-complete:20');
  comments.push({id:22,login:'whatever-thinking-ai',body:retry.conversation[0]});
  const restart=harness(opts);
  await review(restart.ctx({}),restart.exec);
  expect(restart.conversation).toEqual([]);
  expect(restart.reactions).toEqual([]);
});

test('변경 파일로 PR 유형을 여러 개 분류한다', () => {
  const baseComponents = new Set(['Button']);
  const info = {baseComponents, title: 'chore: 정리', issues: [], versionChanged: false};
  expect(classify(parseNameStatus('M\0README.md\0A\0src/components/Button/Button.stories.tsx\0'), info).kinds).toEqual(['light']);
  expect(classify([{status: 'M', path: 'package.json'}, {status: 'M', path: 'CHANGELOG.md'}], {...info, versionChanged: true}))
    .toMatchObject({kinds: ['light', 'release'], dependencies: false});
  expect(classify(parseNameStatus('A\0src/components/Chip/Chip.tsx\0R087\0src/tokens/old.ts\0src/tokens/colors.ts\0'), info))
    .toMatchObject({kinds: ['new-component', 'fix'], newComponents: ['Chip'], changedComponents: [], runtime: ['src/tokens/colors.ts']});
  expect(classify([{status: 'M', path: 'bun.lock'}], info)).toMatchObject({kinds: ['light'], dependencies: true});
});

test('스토리만 바뀌어도 작업 트리가 아닌 PR 커밋의 캔버스·릴리스·미검증 빌드만 기록한다', async () => {
  const path = 'src/components/Button/Button.stories.tsx';
  const {repo, origin, base, head} = fixture({[path]: `export default {parameters:{design:{type:"figma", url:"https://www.figma.com/design/mQ2ETYC6LXGOwVETov3CgO/Kit?node-id=4126-32397"}}};`});
  git(origin, 'tag', '-a', 'v1.0.0', '-m', 'released', base);
  put(repo, {'src/components/Button/Button.figma.ts':'// uncommitted template'});
  const h = harness({repo, head, publish:true, decide:()=>'pass', commitStatus:{
    sha:base, statuses:[{context:'Storybook Publish', state:'success', target_url:'https://675790d317ba346348aa3490-abc.chromatic.com/'}],
  }});
  await review(h.ctx({}), h.exec);
  expect(h.conversation[0]).toContain('적용할 자동 검사가 없습니다');
  expect(h.conversation[0]).not.toContain('LGTM');
  expect(h.reports.at(-1)).toMatchObject({outcome:'published', checks:[], findings:[], componentEvidence:[{
    component:'Button', commit:head, packageVersion:'1.0.0', releaseTag:{name:'v1.0.0', status:'different-commit', commit:base},
    story:{source:{path, blob:git(origin, 'rev-parse', `${head}:${path}`)}, designLinkTarget:{nodeId:'4126:32397'}},
    storybook:{commit:head, status:'candidate-unverified', url:`https://${head.slice(0,7)}--675790d317ba346348aa3490.chromatic.com/`},
    mapping:{domain:'mapping', status:'no-template-at-revision', template:null, expectedComponentSet:{nodeId:'4356:7145'}},
    visual:{domain:'visual', status:'not-compared', snapshot:{status:'absent'}}, decision:{domain:'needs-human'},
  }]});
  expect(h.posts).toEqual([]);
});

test('읽기 모드에서 인증된 디자인 기록의 버전·승인·PNG 무결성을 구분하고 같은 head의 새 승인을 반영한다', async () => {
  const {repo, origin, base, head} = fixture({'src/components/Button/Button.figma.ts':'// url=https://www.figma.com/design/mQ2ETYC6LXGOwVETov3CgO/Kit?node-id=4356-7145'});
  const path = join(dirname(origin), 'design.json');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2WQAAAAASUVORK5CYII=', 'base64');
  writeFileSync(join(dirname(path), 'button.png'), png);
  const record = {source:'authenticated-figma-export', fileKey:'mQ2ETYC6LXGOwVETov3CgO', nodeId:'4356:7145', versionId:'123',
    packageVersion:'1.0.0', releaseCommit:base, png:'button.png', pngSha256:createHash('sha256').update(png).digest('hex')};
  const url = 'https://675790d317ba346348aa3490-testbuild.chromatic.com/';
  const h = harness({repo, head, publish:false, decide:()=>'pass', commitStatus:{sha:head,statuses:[{context:'Storybook Publish',state:'success',target_url:url}]}});
  const state = {};
  for (const approvedBy of [undefined, 'fixture-maintainer']) {
    writeFileSync(path, JSON.stringify({...record, approvedBy}));
    expect(await review({...h.ctx(state), buttonDesign:loadButtonDesignRecord(path)}, h.exec)).toMatchObject({reviewed:1,findings:0,published:0});
    expect(h.reports.at(-1)).toMatchObject({componentEvidence:[{
      storybook:{status:'published-at-commit',commit:head,url}, mapping:{status:'template-target-matches'},
      visual:{status:'not-compared',snapshot:{status:approvedBy ? 'operator-approved' : 'authenticated-unapproved',appliesTo:'same-version-different-commit',versionId:'123'}},
    }]});
  }
  writeFileSync(join(dirname(path), 'button.png'), Buffer.concat([png,Buffer.from([1])]));
  expect(() => loadButtonDesignRecord(path)).toThrow('does not match');
});

test('새 컴포넌트의 등록된 회귀 케이스는 head에서만 판정하고 시각 문제로 보고하지 않는다', async () => {
  const {repo, head} = fixture({'src/components/Chip/Chip.tsx':'export const Chip = () => null;', 'src/components/Chip/Chip.test.tsx':'// existing tests'});
  const dir = join(dirname(repo), 'cases');
  put(dir, {'Chip/label.test.tsx': 'test("레이블", () => {});'});
  const regressions = loadRegressions(dir);
  const h = harness({repo, head, publish:false, regressions, decide:call => call.source ? 'fail' : 'pass'});
  expect(await review(h.ctx({}), h.exec)).toMatchObject({findings:1,published:0});
  expect(h.calls.filter(c => c.source).map(c=>c.rev)).toEqual([head, head]);
  expect(h.reports.at(-1)).toMatchObject({componentEvidence:[],checks:[{id:'component:Chip',head:'pass'},
    {id:'regression:Chip/label.test.tsx',domain:'behavior',head:'fail'}],findings:[{domain:'behavior'}]});
});

test('PR 테스트 실패와 러너 의존성이 바뀐 승인 검사 실패는 참고로만 남긴다', async () => {
  const {repo, head} = fixture({
    'src/components/Button/Button.tsx':'export const Button = () => 1;',
    'src/components/Button/Button.test.tsx':'test("수정된 테스트", () => {});',
    'package.json':'{"name":"daleui","version":"1.0.0","devDependencies":{"vitest":"4.1.12"}}',
  });
  const h = harness({repo, head, publish:true, regressions:approved, decide:call => call.rev === head ? 'fail' : 'pass'});
  expect(await review(h.ctx({}), h.exec)).toMatchObject({findings:0, published:1});
  expect(h.conversation[0]).toContain('실패한 검사');
  expect(h.conversation[0]).not.toContain('LGTM');
  expect(h.reports.at(-1)).toMatchObject({outcome:'published', checks:[
    {id:'pr-tests:src/components/Button/Button.test.tsx', basis:'reference', head:'fail'},
    {id:'regression:Button/pressed.test.tsx', basis:'reference', head:'fail', base:'pass'},
    {id:'existing:all', basis:'reference', head:'fail'},
  ]});
  expect(h.posts).toHaveLength(0);
});

test.skipIf(process.env.DALEUI_DOCKER_SMOKE !== '1')('테스트 없는 신규 컴포넌트의 프로브가 Docker에서 실제로 실행된다', async () => {
  const {repo, head} = fixture({
    'src/components/Chip/Chip.tsx':'export const label = "Chip";',
    'vitest.config.mjs':'export default {test:{include:["never-match.test.ts"]}};',
  }, true);
  const h = harness({repo, head, publish:true, decide:() => 'error'});
  const ctx = h.ctx({});
  const revs: string[] = [];
  ctx.plan = async () => `import { test, expect } from "vitest";
    import { label } from "./Chip";
    test("레이블을 렌더링한다", () => {
      document.body.innerHTML = '<button>' + label + '</button>';
      expect(document.querySelector('button')).toBeInTheDocument();
    });
    test("틀린 레이블을 거절한다", () => { expect(label).toBe("Wrong"); });`;
  ctx.run = (rev, options) => { revs.push(rev); return run(repo, rev, options); };
  expect(await review(ctx, h.exec)).toMatchObject({findings:0, published:1});
  expect(h.conversation[0]).not.toContain('LGTM');
  expect(revs).toEqual([head, head]);
  const report = h.reports.at(-1);
  expect(report).toMatchObject({outcome:'published', checks:[{id:'component:Chip', basis:'reference', head:'fail'}]});
  const checks = report?.checks as {evidence:string[]}[];
  for (const log of checks[0]!.evidence) {
    expect(log).toContain('1 of 2 test(s) failed');
    expect(log).toContain('틀린 레이블을 거절한다');
    expect(log).not.toContain('레이블을 렌더링한다:');
  }
}, 180_000);
