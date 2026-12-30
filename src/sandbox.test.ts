import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import * as path from 'node:path';
import {checkMarkdownLinks, classifyVitest, run, withExplorationSnapshot} from './sandbox';

const SHA = 'a'.repeat(40);
const docker = Bun.spawnSync(['docker', 'version'], {stdout: 'ignore', stderr: 'ignore'}).exitCode === 0;
const daleui = process.env.DALEUI_REPO;

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(['git', '-C', cwd, '-c', 'user.name=harness', '-c', 'user.email=harness@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
}

function tree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'daleui-sandbox-'));
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    fs.writeFileSync(path.join(root, file), body);
  }
  return root;
}

describe('classifyVitest', () => {
  const file = (status: string, tests: {status: string; failureMessages?: string[]}[], message = '') =>
    ({name: '/home/bun/repo/src/A.test.tsx', status, message, assertionResults: tests.map(t => ({fullName: 'A 동작', ...t}))});

  test('failed assertion is a fail', () => {
    const v = classifyVitest({testResults: [file('failed', [{status: 'passed'}, {status: 'failed', failureMessages: ['AssertionError: expected 1 to be 2']}])]}, 1);
    expect(v.status).toBe('fail');
    expect(v.reason).toContain('src/A.test.tsx › A 동작: AssertionError');
  });
  test('file that crashes before any test is a setup error', () => {
    const v = classifyVitest({testResults: [file('failed', [], 'Failed to resolve import "./Missing"')]}, 1);
    expect(v.status).toBe('error');
    expect(v.reason).toContain('Failed to resolve import');
  });
  test('a crashing file outweighs assertion failures elsewhere', () => {
    expect(classifyVitest({testResults: [file('failed', [{status: 'failed'}]), file('failed', [], 'SyntaxError')]}, 1).status).toBe('error');
  });
  test('missing report, empty run and unexplained non-zero exit are errors', () => {
    expect(classifyVitest(undefined, 1).status).toBe('error');
    expect(classifyVitest({testResults: []}, 1).status).toBe('error');
    expect(classifyVitest({testResults: [file('passed', [])]}, 0).status).toBe('error');
    expect(classifyVitest({testResults: [file('passed', [{status: 'skipped'}])]}, 0).status).toBe('error');
    expect(classifyVitest({testResults: [file('passed', [{status: 'passed'}])]}, 1).status).toBe('error');
  });
  test('all passing with exit 0 is a pass', () => {
    expect(classifyVitest({testResults: [file('passed', [{status: 'passed'}, {status: 'skipped'}])]}, 0)).toEqual({status: 'pass', reason: '1 passed, 1 skipped in 1 file(s)'});
  });
});

describe('checkMarkdownLinks', () => {
  let root: string;
  beforeAll(() => {
    root = tree({
      'README.md': [
        '# DaleUI 소개', '', '## Getting Started!', '', '## Getting Started!',
        '[ok](docs/guide.md) [dir](docs/) [abs](/docs/guide.md#설치-방법) [self](#getting-started-1)',
        '[gone](docs/missing.md) [bad anchor](docs/guide.md#nope) [escape](../outside.md)',
        '[web](https://example.com/x.md) [mail](mailto:a@b.c) `[code](inline.md)` <img src="logo.png">',
        '```md', '[fenced](fenced.md)', '```', '<!-- [comment](comment.md) -->',
        '[ref]: <docs/guide%20two.md>', '[![badge](logo.png)](docs/guide.md "title")',
      ].join('\n'),
      'docs/guide.md': '# 설치 방법\n',
      'docs/guide two.md': '',
      'logo.png': '',
      'node_modules/pkg/README.md': '[x](nowhere.md)',
    });
  });
  afterAll(() => fs.rmSync(root, {recursive: true, force: true}));

  test('reports only missing files, unknown anchors and escapes', () => {
    const r = checkMarkdownLinks(fs, path, root);
    expect(r.files).toBe(3);
    expect(r.broken).toEqual([
      'README.md:7 → docs/missing.md (missing)',
      'README.md:7 → docs/guide.md#nope (no such heading)',
      'README.md:7 → ../outside.md (outside the repository)',
    ]);
    expect(r.links).toBe(11);
  });
});

describe('run validation (no Docker)', () => {
  test.each([
    ['short sha', 'abc123', {}],
    ['unknown mode', SHA, {mode: 'deploy'}],
    ['source without component', SHA, {source: 'test()'}],
    ['component without source', SHA, {component: 'Button'}],
    ['generated test plus files', SHA, {source: 'x', component: 'Button', files: ['src/a.test.ts']}],
    ['component path injection', SHA, {source: 'x', component: '../Button'}],
    ['files outside the snapshot', SHA, {files: ['../evil.test.ts']}],
    ['option-like file', SHA, {files: ['--config=x.test.ts']}],
    ['non-test file', SHA, {files: ['src/index.ts']}],
    ['tests options in release mode', SHA, {mode: 'release', files: ['src/a.test.ts']}],
  ] as const)('%s is a setup error', async (_, sha, options) => {
    const r = await run('.', sha, options as never);
    expect(r.status).toBe('error');
  });
});

describe.skipIf(!docker)('run in Docker (light mode)', () => {
  let repo: string, good: string, bad: string;
  beforeAll(() => {
    repo = tree({'README.md': '# Docs\n[guide](docs/guide.md#intro)\n', 'docs/guide.md': '## Intro\n'});
    git(repo, 'init', '-q');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'good');
    good = git(repo, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(repo, 'README.md'), '# Docs\n[guide](docs/gone.md)\n');
    git(repo, 'commit', '-qam', 'bad');
    bad = git(repo, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(repo, 'README.md'), 'uncommitted edits are not visible');
  });
  afterAll(() => fs.rmSync(repo, {recursive: true, force: true}));

  test('checks the committed snapshot, not the working tree', async () => {
    const r = await run(repo, good, {mode: 'light'});
    expect(r.log).toContain('checked 1 local link(s) in 2 Markdown file(s)');
    expect(r.status).toBe('pass');
  }, 120_000);
  test('broken link is a fail', async () => {
    const r = await run(repo, bad, {mode: 'light', files:['README.md']});
    expect(r.status).toBe('fail');
    expect(r.log).toContain('broken: README.md:2 → docs/gone.md (missing)');
  }, 120_000);
  test('unknown commit is a setup error', async () => {
    expect((await run(repo, 'b'.repeat(40), {mode: 'light'})).status).toBe('error');
  }, 60_000);
});

// Full DaleUI runs need registry access and minutes each: DALEUI_REPO=../daleui bun test src/sandbox.test.ts
describe.skipIf(!docker || !daleui)('run in Docker against DaleUI', () => {
  const sha = daleui ? git(daleui, 'rev-parse', 'HEAD') : '';
  const repo = daleui ?? '';
  const generated = (body: string) => `import { render, screen } from "@testing-library/react";\nimport { test, expect } from "vitest";\nimport { Button } from "./Button";\n\n${body}\n`;

  test('shared exploration dependencies never share generated files or revisions', async () => {
    await withExplorationSnapshot(repo, sha, async seed => {
      const first = await withExplorationSnapshot(repo, sha, other => run(repo, sha, {
        component: 'Button', source: generated('test("첫 번째", () => { render(<Button>이전</Button>); expect(screen.getByRole("button")).toHaveTextContent("이전"); });'),
      }, other));
      expect(first.status).toBe('pass');
      const second = await run(repo, sha, {
        component: 'Button', source: generated('test("두 번째", () => { render(<Button>다음</Button>); expect(screen.getByRole("button")).toHaveTextContent("다음"); });'),
      }, seed);
      expect(second.status).toBe('pass');
      const mismatch = await run(repo, SHA, {component: 'Button', files: ['src/components/Button/Button.test.tsx']}, seed);
      expect(mismatch.status).toBe('error');
      expect(mismatch.log).toContain('revision mismatch');
    });
  }, 360_000);

  test('selected Vitest files pass', async () => {
    const r = await run(repo, sha, {component:'Button',files: ['src/components/Button/Button.test.tsx']});
    expect(r.log).toStartWith('pass:');
  }, 1_200_000);
  test('generated test with a wrong expectation is a fail', async () => {
    const r = await run(repo, sha, {component: 'Button', source: generated('test("버튼 텍스트", () => {\n  render(<Button>확인</Button>);\n  expect(screen.getByRole("button")).toHaveTextContent("취소");\n});')});
    expect(r.log).toStartWith('fail:');
  }, 1_200_000);
  test('generated test importing a missing module is a setup error', async () => {
    const r = await run(repo, sha, {component: 'Button', source: 'import { Nope } from "./Nope";\nimport { test } from "vitest";\ntest("없음", () => { Nope(); });\n'});
    expect(r.log).toStartWith('error:');
  }, 1_200_000);
  test('release build packs and installs with working exports, CSS and types', async () => {
    const r = await run(repo, sha, {mode: 'release'});
    expect(r.log).toStartWith('pass:');
  }, 1_800_000);
});
