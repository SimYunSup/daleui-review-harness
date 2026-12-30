import {randomUUID} from 'node:crypto';
import {mkdir, readdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {exploreBrowser, historyOf, type History, type Mode, type Profile} from './browser-explore';
import {compareHistory, compileTest} from './browser-history';
import {command, plan, planModel} from './runtime';
import {withBrowserSessions, type ExplorationSnapshot} from './sandbox';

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

export async function scheduledBrowser(dir: string, seed: ExplorationSnapshot) {
  const {repo, sha, installMs} = seed;
  const base = join(dir, 'browser');
  const [component] = await browserTargets(repo, sha, base);
  const {folder, runs, changes} = await runBrowserTarget({repo, sha, base, component, seed, mode: 'agent', steps: 8,
    profiles: [{...desktop, engine: 'chromium', persona: 'keyboard'}, {...desktop, engine: 'chromium', persona: 'mouse'}]});
  return {kind: 'browser-sweep', component, sha, installMs, folder, changes,
    runs: runs.map(({name, classification, steps, modelCalls, missedBranches}) => ({
      name, classification, steps: steps.length, modelCalls, missedBranches: missedBranches.length,
      error: steps.find(step => step.status === 'error')?.actual,
    }))};
}
