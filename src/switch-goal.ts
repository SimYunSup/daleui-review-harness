import {mkdir} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {componentReference, referencePath} from './contract';
import {command} from './runtime';
import {runSnapshotProbe} from './sandbox';

const labels = {
  mount: '초기 렌더링', Tab: 'Tab으로 이동', Space: 'Space로 전환',
  accept: '부모가 요청 반영 버튼 클릭', reset: '폼 초기화 버튼 클릭',
};
type Action = keyof typeof labels;
const journeys = [
  {name: '비제어 · 키보드로 켰다가 끄기', mode: 'uncontrolled', initial: false, actions: ['mount', 'Tab', 'Space', 'Space']},
  {name: '제어 · 부모가 꺼짐 유지 후 승인', mode: 'hold', initial: false, actions: ['mount', 'Tab', 'Space', 'accept']},
  {name: '제어 · 부모가 켜짐 유지 후 승인', mode: 'hold', initial: true, actions: ['mount', 'Tab', 'Space', 'accept']},
  {name: '비제어 · 켜진 상태에서 끈 뒤 폼 초기화', mode: 'uncontrolled', initial: true, actions: ['mount', 'Tab', 'Space', 'reset']},
] as const;
type Journey = typeof journeys[number];
type State = {
  focused: boolean; parent: boolean | null; requests: boolean[]; checked: boolean;
  accessible: boolean | null; track: string | null; thumb: string; form: string[][];
};
type Snapshot = State & {ariaChecked: string | null; resets: number; offset: number; background: string; outline: string};
type Attempt = (Snapshot | {error: string})[];

function summary(state: State) {
  const parent = state.parent === null ? '' : `부모=${state.parent} · `;
  return `${parent}onChange=${JSON.stringify(state.requests)} · 초점=${state.focused} · checked=${state.checked} · 접근성=${state.accessible} · 트랙=${state.track} · 손잡이=${state.thumb} · FormData=${JSON.stringify(state.form)}`;
}

function steps({mode, initial, actions}: Journey, attempt: Attempt) {
  let checked: boolean = initial;
  const requests: boolean[] = [];
  return actions.map((input: Action, index) => {
    if (input === 'Space') {
      requests.push(!checked);
      if (mode !== 'hold') checked = !checked;
    }
    if (input === 'accept') checked = requests.at(-1)!;
    const target: State = {
      parent: mode === 'hold' ? checked : null, requests, focused: input === 'Tab' || input === 'Space',
      checked, accessible: checked, track: checked ? 'checked' : 'unchecked', thumb: checked ? 'right' : 'left',
      form: checked ? [['notifications', 'on']] : [],
    };
    const expected = input === 'reset'
      ? `defaultChecked=${initial}과 비교 (reset 복귀는 공개 계약으로 가정하지 않음)`
      : summary(target);
    const step = {action: labels[input], input, expected};
    const snapshot = attempt[index];
    if (!snapshot) return {...step, status: 'skipped', actual: '앞 단계에서 중단되어 미실행'};
    if ('error' in snapshot) return {...step, status: 'error', actual: snapshot.error};
    const actual = `${summary(snapshot)} · aria-checked=${snapshot.ariaChecked ?? '없음(네이티브)'}`;
    if (input === 'reset') {
      if (snapshot.resets !== 1) return {...step, snapshot, status: 'error', actual: `reset 이벤트 ${snapshot.resets}회 · ${actual}`};
      const start = attempt[0] as Snapshot;
      const restored = (['checked', 'accessible', 'ariaChecked', 'track', 'thumb', 'form'] as const)
        .every(key => isDeepStrictEqual(start[key], snapshot[key]));
      return {...step, snapshot, status: 'observed', actual: `초기 상태와 ${restored ? '일치' : '불일치'} · ${actual}`};
    }
    const differences: string[] = (Object.keys(target) as (keyof State)[])
      .filter(key => !isDeepStrictEqual(target[key], snapshot[key]));
    if (snapshot.ariaChecked !== null && snapshot.ariaChecked !== String(checked)) differences.push('aria-checked');
    return {...step, snapshot, differences, actual, status: differences.length ? 'fail' : 'pass'};
  });
}

export function switchRuns(attempts: [Attempt[], Attempt[]]) {
  const missedBranches: string[] = [];
  const runs = journeys.flatMap((journey, index) => {
    const results = attempts.map(attempt => steps(journey, attempt[index]));
    const signatures = results.map(result => result.map(({status, actual}) => [status, actual]));
    const same = isDeepStrictEqual(signatures[0], signatures[1]);
    const statuses = results.flat().map(step => step.status);
    const failed = statuses.includes('fail');
    const incomplete = statuses.includes('error') || (!failed && statuses.includes('skipped'));
    const classification = incomplete ? 'environment' : !same ? 'flaky' : failed ? 'reproducible-failure' : 'passed';
    const reproduction = incomplete ? '실행 오류 또는 미완료 · 재현 판정 제외' : !same ? '두 실행의 결과가 다름'
      : failed ? '새 세션에서 같은 불일치 2회 재현' : '새 세션 2회 결과 일치';
    return results.map((steps, i) => {
      const name = `${journey.name} · ${i + 1}차`;
      for (const step of steps) {
        if (step.status === 'skipped' || step.status === 'error') missedBranches.push(`${name}: ${step.action}`);
      }
      return {name, reproduction, classification, steps};
    });
  });
  return {runs, missedBranches};
}

async function exploreSwitch(repo: string, ref: string) {
  const git = (...args: string[]) => command('git', ['-C', repo, ...args]);
  const meta = {title: 'DaleUI Switch · 키보드와 폼 상태', basis: 'reference', ref, sha: '', captured: new Date().toISOString()};
  try {
    meta.sha = await git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`);
    const source = 'src/components/Switch/Switch.tsx';
    if (!await git('ls-tree', '--name-only', meta.sha, '--', source)) throw Error(`${meta.sha}에 ${source} 없음 · Switch가 있는 커밋을 지정하세요.`);
    const reference = componentReference(await git('cat-file', 'blob', `${meta.sha}:${referencePath}`), 'Switch');
    if (!reference) throw Error(`${referencePath}에 Switch 공개 계약 없음`);
    const dir = new URL('../probes/switch-goal/', import.meta.url);
    const [app, probe] = await Promise.all(['app.tsx', 'probe.mjs'].map(file => Bun.file(new URL(file, dir)).text()));
    const stdout = await runSnapshotProbe(repo, meta.sha, app, `const journeys = ${JSON.stringify(journeys)};\n${probe}`);
    const {versions, attempts} = JSON.parse(stdout);
    return {...meta, source, contract: {path: referencePath, reference}, versions, ...switchRuns(attempts)};
  } catch (error) {
    const actual = error instanceof Error ? error.message : String(error);
    return {...meta, runs: [{name: '실행 준비', classification: 'environment', reproduction: '재현 판정 제외', steps: [
      {action: '커밋 고정 및 브라우저 실행', expected: 'Switch를 Chromium에서 두 번 관찰', actual, status: 'error'},
    ]}], missedBranches: journeys.map(journey => journey.name)};
  }
}

if (import.meta.main) {
  const [ref = 'HEAD', ...rest] = Bun.argv.slice(2);
  if (rest.length) throw Error('Usage: bun run explore:switch [git-ref]');
  const root = resolve(import.meta.dir, '..');
  const repo = resolve(process.env.DALEUI_REPO ?? join(root, '../daleui'));
  const dir = resolve(process.env.DALEUI_STATE_DIR ?? join(root, '.harness'));
  const report = await exploreSwitch(repo, ref);
  const file = join(dir, 'switch-goal.json');
  await mkdir(dir, {recursive: true});
  const rerun = report.sha ? `bun run explore:switch ${report.sha}` : undefined;
  await Bun.write(file, JSON.stringify({...report, rerun}, null, 2));
  console.log(file);
  for (const run of report.runs) {
    console.log(`${run.name}: ${run.reproduction}`);
    for (const step of run.steps) {
      if (step.status === 'fail' || step.status === 'error') console.error(`  ${step.action}: ${step.actual}`);
    }
    if (run.classification !== 'passed') process.exitCode = 1;
  }
}
