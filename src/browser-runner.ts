import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {exploreBrowser, historyOf, type History, type Journey, type Mode, type Profile} from './browser-explore';
import {compareHistory, compileTest} from './browser-history';
import {command, plan, planModel} from './runtime';
import {withBrowserSessions, type ExplorationSnapshot} from './sandbox';
import type {StateContext} from './types';

export const desktop = {width: 1024, height: 720, contrast: 'no-preference', reducedMotion: 'no-preference'} as const;
const historyLimit = 30;
const automaticFolder = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-auto-[a-f0-9-]{36}$/;

export async function browserTargets(repo: string, sha: string, base: string,
  {requested, since, all}: {requested?: string; since?: string; all?: boolean} = {}) {
  const files = (await command('git', ['-C', repo, 'ls-tree','-r','--name-only',sha,'--','src/components'])).split('\n');
  const components = files.flatMap(file => {
    const match = /^src\/components\/([A-Z][A-Za-z0-9]*)\/\1\.stories\.tsx$/.exec(file);
    return match ? [match[1]] : [];
  });
  if (!components.length || (requested && !components.includes(requested))) throw Error(`${requested ?? sha}: 탐색할 스토리가 없습니다. 가능한 대상: ${components.join(', ')}`);
  if (requested) return [requested];
  if (since) {
    const changed = (await command('git', ['-C', repo, 'diff','--name-only',since,sha,'--','src','panda.config.ts','bun.lock','package.json'])).split('\n').filter(Boolean);
    if (changed.some(file => !components.some(name => file.startsWith(`src/components/${name}/`)))) return components;
    return components.filter(name => changed.some(file => file.startsWith(`src/components/${name}/`)));
  }
  if (all) return components;
  await mkdir(base, {recursive: true});
  const dirs = new Set(await readdir(base));
  const times = await Promise.all(components.map(async name => {
    if (!dirs.has(name)) return '';
    const entries = await readdir(join(base, name), {withFileTypes: true});
    return entries.filter(e => e.isDirectory()).map(e => e.name).sort().at(-1) ?? '';
  }));
  const oldest = times.reduce((best, time, i) => time < times[best] ? i : best, 0);
  return [components[oldest]];
}

interface BrowserTarget {
  repo: string; sha: string; base: string; component: string; profiles: Profile[];
  steps: number; mode: Mode; story?: string; since?: string; seed?: ExplorationSnapshot;
}

export async function runBrowserTarget({repo, sha, base, component, profiles, steps, mode, story, since, seed}: BrowserTarget) {
  const captured = new Date().toISOString();
  const directory = join(base, component);
  await mkdir(directory, {recursive: true});
  const entries = (await readdir(directory, {withFileTypes: true})).filter(e => e.isDirectory()).map(e => e.name).sort();
  const folder = join(directory, `${captured.replaceAll(':','-')}-${seed ? 'auto-' : ''}${randomUUID()}`);
  await mkdir(folder, {mode: 0o700});
  const write = (file: string, body: string) => writeFile(join(folder, file), body, {flag: 'wx', mode: 0o600});
  console.log(`${component} · ${sha} · ${folder}`);
  try {
    const history: History[] = [];
    for (const name of entries.slice(-historyLimit)) {
      const file = Bun.file(join(directory, name, 'history.json'));
      if (await file.exists()) history.push(...await file.json() as History[]);
    }
    const worker = await Bun.file(join(import.meta.dir, '../probes/browser/worker.mjs')).text();
    const runs = (await withBrowserSessions(repo, sha, component, worker, profiles.length, (exchange, index) =>
      exploreBrowser(exchange, {component, profile: profiles[index], steps, story, history, mode, plan}), seed)).flat();
    const current = runs.map(historyOf);
    const paths = current.filter(item => item.complete);
    const changes = compareHistory(history, current);
    const report = {title: `DaleUI · ${component}`, basis: 'reference', component, sha, since, captured, mode,
      model: mode === 'robot' ? null : planModel(), runs, changes};
    await write('report.json', JSON.stringify(report));
    if (paths.length) await write(`${component}.spec.mjs`, compileTest(worker, {component, sha, paths}));
    await write('history.json', JSON.stringify(current));
    return {folder, runs, changes};
  } catch (error) {
    await write('error.json', JSON.stringify({component, sha, captured, message: String(error).slice(-2000)}));
    throw error;
  } finally {
    if (seed) {
      for (const name of entries.filter(name => automaticFolder.test(name)).slice(0, 1 - historyLimit)) {
        await rm(join(directory, name), {recursive: true, force: true});
      }
    }
  }
}

const issueLabels: Record<string, string> = {
  'horizontal-overflow': '화면 너비를 벗어나는 콘텐츠',
  'focus-hidden': '숨겨진 요소에 포커스가 이동함',
  'checked-aria-mismatch': '선택 상태와 접근성 속성이 다름',
  'checked-visual-mismatch': '선택 상태와 화면 표시가 다름',
  'checked-formdata-mismatch': '선택 상태와 폼 제출값이 다름',
  'clipped-control': '조작 요소의 일부가 잘림',
  'missing-accessible-control': '접근성 트리에서 선택 항목을 찾을 수 없음',
  'missing-accessible-name': '조작 요소에 접근 가능한 이름이 없음',
  'page-error': '브라우저에서 스크립트 오류 발생',
};

export function browserFindings(component: string, runs: readonly Journey[]) {
  const findings = [];
  const seen = new Set<string>();
  for (const run of runs) {
    if (run.classification !== 'reproducible-failure' || !/^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/.test(run.story)) continue;
    const {engine, persona} = run.profile;
    const failed = run.steps.find(step => step.status === 'fail');
    for (const issue of failed?.snapshot?.issues ?? []) {
      if (!Object.hasOwn(issueLabels, issue)) continue;
      // The same issue can be reached by several profiles, paths and commits.
      const fingerprint = createHash('sha256').update(JSON.stringify(['browser', component, run.story, issue])).digest('hex').slice(0, 24);
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      // Keep page text, screenshots and model output in the local report.
      const path = run.steps.map(step => step.action.split(/[: ]/, 1)[0]).filter(verb => /^[A-Za-z0-9_+-]{1,32}$/.test(verb));
      const behavior = `브라우저 · ${run.story} · ${engine}/${persona}\n${issueLabels[issue]} (${issue})\n조작: ${path.join(' → ')}`;
      findings.push({kind: 'browser-case', component, classification: run.classification, fingerprint,
        story: run.story, engine, persona, issue, behavior});
    }
  }
  return findings;
}

export async function scheduledBrowser(dir: string, seed: ExplorationSnapshot, report: StateContext['report']) {
  const {repo, sha, installMs} = seed;
  const base = join(dir, 'browser');
  const [component] = await browserTargets(repo, sha, base);
  const {folder, runs, changes} = await runBrowserTarget({repo, sha, base, component, seed, mode: 'agent', steps: 8,
    profiles: [{...desktop, engine: 'chromium', persona: 'keyboard'}, {...desktop, engine: 'chromium', persona: 'mouse'}]});
  for (const finding of browserFindings(component, runs)) report({...finding, sha, folder});
  return {kind: 'browser-sweep', component, sha, installMs, folder, changes,
    runs: runs.map(({name, classification, steps, modelCalls, missedBranches}) => ({
      name, classification, steps: steps.length, modelCalls, missedBranches: missedBranches.length,
      error: steps.find(step => step.status === 'error')?.actual,
    }))};
}
