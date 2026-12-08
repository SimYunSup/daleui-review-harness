import {afterEach, expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {classify, parseNameStatus, review, type Exec} from './review';
import {regressions as loadRegressions, type Regression} from './regressions';
import {loadButtonDesignRecord} from './button-evidence';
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
function fixture(prFiles?: Record<string,string>) {
  const root = mkdtempSync(join(tmpdir(), 'daleui-review-'));
  roots.push(root);
  const origin = join(root, 'origin');
  git(root, 'init', '-q', '-b', 'main', origin);
  put(origin, {
    'package.json': '{"name":"daleui","version":"1.0.0"}\n',
    'src/index.ts': 'export * from "./components/Button/Button";\n',
    'src/components/Button/Button.tsx': 'export function Button() {\n  return null;\n}\n',
    'src/components/Button/Button.test.tsx': 'test("버튼", () => {});\n',
  });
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

function harness(opts: {repo: string; head: string; publish: boolean; decide: (call: Call, attempt: number) => Status; commitStatus?: unknown; liveHead?: string; prior?: {inline?: string[]; conversation?: string[]}; rejectInline?: boolean; issues?: number[]; regressions?: Regression[]}) {
  const posts: Review[] = [], conversation: string[] = [], ghCalls: string[] = [], calls: Call[] = [], reports: Record<string, unknown>[] = [];
  const exec: Exec = async (exe, args, input) => {
    if (exe === 'git') return git(args[1] ?? '.', ...args.slice(2));
    ghCalls.push(args.join(' '));
    if (args[0] === 'pr' && args[1] === 'list') return JSON.stringify([{
      number: 7, title: 'Button 눌림 상태와 Chip 추가', body: '', url: 'https://example.test/pull/7', headRefOid: opts.head, baseRefName: 'main', isDraft: false,
      closingIssuesReferences: (opts.issues ?? []).map(number => ({number, repository: {name: 'daleui', owner: {login: 'DaleStudy'}}})),
    }]);
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({headRefOid: opts.liveHead ?? opts.head, state: 'OPEN', isDraft: false});
    if (args[0] === 'issue') return JSON.stringify({title: '버튼 눌림 상태 누락', body: 'aria-pressed가 없다', labels: [{name: 'bug'}]});
    if (args.includes('POST') && args.includes('repos/DaleStudy/daleui/pulls/7/reviews')) {
      if (opts.rejectInline) throw Error('gh: diff line invalid (HTTP 422)');
      posts.push(JSON.parse(input ?? '') as Review);
      return '{}';
    }
    if (args.includes('POST') && args.includes('repos/DaleStudy/daleui/issues/7/comments')) {
      conversation.push(JSON.parse(input ?? '').body);
      return '{}';
    }
    if (args[0] === 'api' && args[1] === `repos/DaleStudy/daleui/commits/${opts.head}/status`) return JSON.stringify(opts.commitStatus ?? {});
    if (args[0] === 'api' && args[1] === '--paginate') {
      const bodies = args[2]?.endsWith('pulls/7/comments') ? opts.prior?.inline : args[2]?.endsWith('issues/7/comments') ? opts.prior?.conversation : [];
      return (bodies ?? []).map(b => JSON.stringify(b)).join('\n');
    }
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const seen = new Map<string, number>();
  const ctx = (state: Record<string, unknown>): ReviewContext => ({
    repo: opts.repo, state, publish: opts.publish, ...(opts.regressions ? {regressions: opts.regressions} : {}),
    report: record => { reports.push(record); },
    plan: async prompt => prompt.includes('regression test') ? '```tsx\ntest("재현", () => {});\n```' : '[]',
    run: async (rev, options) => {
      const call = {rev, ...options};
      const id = JSON.stringify(call);
      const attempt = seen.get(id) ?? 0;
      seen.set(id, attempt + 1);
      calls.push(call);
      return {status: opts.decide(call, attempt), log: `${call.component ?? 'all'}@${rev.slice(0, 7)}`};
    },
  });
  return {exec, ctx, posts, conversation, ghCalls, calls, reports};
}

test('재현 가능한 회귀는 COMMENT 리뷰 하나와 변경 라인 코멘트로 게시하고, 이전 리뷰와 중복되면 다시 게시하지 않는다', async () => {
  const {repo, base, head} = fixture();
  const decide = (call: Call): Status =>
    call.source === undefined && call.component === 'Button' ? (call.rev === head ? 'fail' : 'pass')
      : call.source !== undefined ? (call.rev === head ? 'pass' : 'fail')
        : 'pass';
  const h = harness({repo, head, publish: true, issues: [12], decide});
  const state: Record<string, unknown> = {};
  expect(await review(h.ctx(state), h.exec)).toEqual({open: 1, reviewed: 1, skipped: 0, findings: 1, published: 1});

  expect(h.posts).toHaveLength(1);
  const [posted] = h.posts;
  expect(posted?.event).toBe('COMMENT');
  expect(posted?.commit_id).toBe(head);
  expect(posted?.comments.map(c => [c.path, c.line, c.side])).toEqual([['src/components/Button/Button.tsx', 4, 'RIGHT']]);
  expect(posted?.comments[0]?.body).toContain('👍');
  expect(posted?.comments[0]?.body).toContain('👎');
  expect(h.conversation).toEqual([]);
  expect(h.reports.at(-1)?.kinds).toEqual(['new-component', 'fix']);
  // New component: head only, never compared against base.
  expect(h.calls.filter(c => c.component === 'Chip').map(c => c.rev)).toEqual([head]);
  // Regression confirmed twice on each side; the issue repro passing at head needs no base run.
  expect(h.calls.filter(c => c.component === 'Button' && c.source === undefined).map(c => c.rev)).toEqual([head, head, base, base]);
  expect(h.calls.filter(c => c.source !== undefined).map(c => [c.rev, c.source?.includes('재현')])).toEqual([[head, true]]);

  const runs = h.calls.length;
  expect(await review(h.ctx(state), h.exec)).toMatchObject({reviewed: 0, skipped: 1, published: 0});
  expect(h.calls).toHaveLength(runs);

  const again = harness({repo, head, publish: true, issues: [12], prior: {inline: [posted!.comments[0]!.body]}, decide});
  expect(await review(again.ctx({}), again.exec)).toMatchObject({findings: 0, published: 0});
  expect(again.posts).toHaveLength(0);
});

test('라인이 없는 지적만 개별 PR 대화 코멘트로 게시한다', async () => {
  const {repo, head} = fixture({
    'src/index.ts': 'export const x = 1;\n',
    'src/components/Button/Button.tsx': 'export const Button = () => 1;\n',
  });
  const h = harness({repo, head, publish:true, decide:call => call.rev === head ? 'fail' : 'pass'});
  expect(await review(h.ctx({}), h.exec)).toMatchObject({findings:2, published:1});
  expect(h.posts[0]?.comments.map(c => c.path)).toEqual(['src/components/Button/Button.tsx']);
  expect(h.conversation).toHaveLength(1);
  expect(h.conversation[0]).toContain('전체 기존 테스트 회귀');
  expect(h.conversation[0]).toContain('👎');
  const marker = h.conversation[0]!.slice(h.conversation[0]!.lastIndexOf('<!--'));
  expect(h.posts[0]?.body).not.toContain(marker);
});

test('422 뒤 일부 지적만 게시되면 재실행은 아직 없는 코멘트만 게시한다', async () => {
  const {repo, head} = fixture();
  const opts = {repo, head, publish:true, rejectInline:true, decide:(call: Call): Status => call.rev === head ? 'fail' : 'pass'};
  const h = harness(opts);
  const state = {};
  await review(h.ctx(state), async (exe, args, input) => {
    if (args.includes('POST') && h.conversation.length === 1) throw Error('HTTP 503');
    return h.exec(exe, args, input);
  });
  expect(h.reports.at(-1)?.outcome).toBe('error');
  expect(h.conversation).toHaveLength(1);
  expect(h.conversation[0]).toContain('Chip 검증');
  const retry = harness({...opts, prior:{conversation:h.conversation}});
  expect(await review(retry.ctx(state), retry.exec)).toMatchObject({findings:1, published:1});
  expect(retry.conversation).toHaveLength(1);
  expect(retry.conversation[0]).toContain('Button 기존 테스트 회귀');
  expect(retry.conversation[0]).toContain('👍');
});

test('불안정·인프라 오류·기존 실패는 지적하지 않고, 이슈가 head에서도 재현되면 지적한다', async () => {
  const {repo, head} = fixture();
  const h = harness({repo, head, publish: true, issues: [12], decide: (call, attempt) =>
    call.component === 'Chip' ? 'error'
      : call.source === undefined ? (call.rev === head ? (attempt === 0 ? 'fail' : 'pass') : 'pass')
        : 'fail'});
  const state: Record<string, unknown> = {};
  expect(await review(h.ctx(state), h.exec)).toMatchObject({findings: 1, published: 1});
  expect(h.reports.at(-1)?.checks).toMatchObject([{id: 'component:Chip', head: 'error'}, {id: 'existing:Button', head: 'flaky'}, {id: 'repro:12', head: 'fail', base: 'fail'}]);
  expect(h.posts[0]?.comments[0]?.body).toContain('#12 재현 테스트');

  const preexisting = harness({repo, head, publish: true, decide: call => call.component === 'Button' ? 'fail' : 'pass'});
  expect(await review(preexisting.ctx({}), preexisting.exec)).toMatchObject({findings: 0, published: 0});
  expect(preexisting.posts).toHaveLength(0);
});

test('publish가 없거나 head가 바뀌면 쓰기 요청을 보내지 않고, 바뀐 head는 다음 실행에서 다시 검사한다', async () => {
  const {repo, head} = fixture();
  const decide = (call: Call): Status => call.component === 'Button' && call.rev === head ? 'fail' : 'pass';
  const regressions = [{component: 'Button', id: 'Button/pressed.test.tsx', source: 'test("눌림", () => {});'}];
  const dry = harness({repo, head, publish: false, decide, regressions});
  const state: Record<string, unknown> = {};
  expect(await review(dry.ctx(state), dry.exec)).toMatchObject({findings: 2, published: 0});
  expect(dry.ghCalls.filter(a => a.includes('POST') || a.startsWith('pr view'))).toEqual([]);
  expect(dry.reports.at(-1)).toMatchObject({outcome: 'dry-run', checks: [{id: 'component:Chip'}, {id: 'existing:Button'}, {id: 'regression:Button/pressed.test.tsx', head: 'fail', base: 'pass'}]});

  const moved = harness({repo, head, publish: true, liveHead: 'f'.repeat(40), decide});
  expect(await review(moved.ctx(state), moved.exec)).toMatchObject({findings: 1, published: 0});
  expect(moved.posts).toHaveLength(0);
  expect(moved.reports.at(-1)?.outcome).toBe('unstable');
  expect(await review(moved.ctx(state), moved.exec)).toMatchObject({reviewed: 1});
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
  expect(h.reports.at(-1)).toMatchObject({outcome:'needs-human', checks:[], findings:[], componentEvidence:[{
    component:'Button', commit:head, packageVersion:'1.0.0', releaseTag:{name:'v1.0.0', status:'different-commit', commit:base},
    story:{source:{path, blob:git(origin, 'rev-parse', `${head}:${path}`)}, designLinkTarget:{nodeId:'4126:32397'}},
    storybook:{commit:head, status:'candidate-unverified', url:`https://${head.slice(0,7)}--675790d317ba346348aa3490.chromatic.com/`},
    mapping:{domain:'mapping', status:'no-template-at-revision', template:null, expectedComponentSet:{nodeId:'4356:7145'}},
    visual:{domain:'visual', status:'not-compared', snapshot:{status:'absent'}}, decision:{domain:'needs-human'},
  }]});
  expect(h.posts).toEqual([]);
});

test('인증된 디자인 기록의 버전·승인·PNG 무결성을 구분하고 같은 head의 새 승인을 반영한다', async () => {
  const {repo, origin, base, head} = fixture({'src/components/Button/Button.figma.ts':'// url=https://www.figma.com/design/mQ2ETYC6LXGOwVETov3CgO/Kit?node-id=4356-7145'});
  const path = join(dirname(origin), 'design.json');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2WQAAAAASUVORK5CYII=', 'base64');
  writeFileSync(join(dirname(path), 'button.png'), png);
  const record = {source:'authenticated-figma-export', fileKey:'mQ2ETYC6LXGOwVETov3CgO', nodeId:'4356:7145', versionId:'123',
    packageVersion:'1.0.0', releaseCommit:base, png:'button.png', pngSha256:createHash('sha256').update(png).digest('hex')};
  const url = 'https://675790d317ba346348aa3490-testbuild.chromatic.com/';
  const h = harness({repo, head, publish:true, decide:()=>'pass', commitStatus:{sha:head,statuses:[{context:'Storybook Publish',state:'success',target_url:url}]}});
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
