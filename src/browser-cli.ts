import {randomUUID} from 'node:crypto';
import {mkdir, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {exploreBrowser, historyOf, type History, type Mode, type Profile} from './browser-explore';
import {compareHistory, compileTest, parseSuite} from './browser-history';
import {command, plan, planModel} from './runtime';
import {runSnapshotProbe, storyApp, withBrowserSessions} from './sandbox';

const desktop = {width: 1024, height: 720, contrast: 'no-preference', reducedMotion: 'no-preference'} as const;
const matrix: Profile[] = [
  {...desktop, engine: 'chromium', persona: 'keyboard'},
  {...desktop, engine: 'firefox', persona: 'mouse', contrast: 'more'},
  {...desktop, engine: 'webkit', persona: 'touch', width: 390, height: 844, reducedMotion: 'reduce'},
];
const usage = `bun run explore:browser [Component] [--ref REF] [--story Export] [--mode agent|hybrid|robot] [--steps 1..32]
    [--matrix | --engine chromium|firefox|webkit --persona keyboard|mouse|touch --contrast --reduce-motion]
    [--all | --since REF]
bun run explore:browser --replay FILE.spec.mjs [--ref REF]`;

async function historyAt(dir: string) {
  const history: History[] = [];
  const entries = (await readdir(dir, {withFileTypes: true})).filter(e => e.isDirectory()).map(e => e.name).sort();
  for (const name of entries.slice(-30)) {
    const file = Bun.file(join(dir, name, 'history.json'));
    if (await file.exists()) history.push(...await file.json() as History[]);
  }
  return history;
}

async function main() {
  const {positionals, values} = parseArgs({args: Bun.argv.slice(2), allowPositionals: true, options: {
    ref: {type:'string'}, story: {type:'string'}, steps: {type:'string'}, mode: {type:'string'},
    engine: {type:'string'}, persona: {type:'string'}, matrix: {type:'boolean'}, contrast: {type:'boolean'},
    'reduce-motion': {type:'boolean'}, since: {type:'string'}, all: {type:'boolean'}, replay: {type:'string'}, help: {type:'boolean'},
  }});
  if (values.help) { console.log(usage); return; }
  const [requested] = positionals;
  const steps = Number(values.steps ?? 8);
  const mode = values.mode ?? 'agent';
  const persona = values.persona ?? 'keyboard';
  const engine = values.engine ?? 'chromium';
  const single = values.persona || values.engine || values.contrast || values['reduce-motion'];
  if (positionals.length > 1 || (requested && !/^[A-Z][A-Za-z0-9]*$/.test(requested)) ||
    (values.story !== undefined && (!requested || !/^[A-Za-z_$][\w$]{0,127}$/.test(values.story))) ||
    (values.matrix && single) || !['keyboard','mouse','touch'].includes(persona) ||
    !['chromium','firefox','webkit'].includes(engine) || !Number.isInteger(steps) || steps < 1 || steps > 32 ||
    !['robot','agent','hybrid'].includes(mode) || [requested, values.since, values.all, values.replay].filter(Boolean).length > 1 ||
    (values.replay !== undefined && (!values.replay || Object.keys(values).some(key => key !== 'ref' && key !== 'replay')))) throw Error(usage);
  const root = resolve(import.meta.dir, '..');
  const repo = resolve(process.env.DALEUI_REPO ?? join(root, '../daleui'));
  const base = join(resolve(process.env.DALEUI_STATE_DIR ?? join(root, '.harness')), 'browser');
  const git = (...args: string[]) => command('git', ['-C', repo, ...args]);
  const revision = (ref: string) => git('rev-parse','--verify','--end-of-options',`${ref}^{commit}`);
  const worker = await Bun.file(join(root, 'probes/browser/worker.mjs')).text();
  if (values.replay) {
    const suite = parseSuite(await Bun.file(values.replay).text());
    const target = await revision(values.ref ?? suite.sha);
    console.log(`Playwright · ${suite.component} · ${target}`);
    console.log(await runSnapshotProbe(repo, target, await storyApp(suite.component), compileTest(worker, suite)));
    return;
  }
  const sha = await revision(values.ref ?? 'HEAD');
  const files = (await git('ls-tree','-r','--name-only',sha,'--','src/components')).split('\n');
  const components = files.flatMap(file => {
    const match = /^src\/components\/([A-Z][A-Za-z0-9]*)\/\1\.stories\.tsx$/.exec(file);
    return match ? [match[1]] : [];
  });
  if (!components.length || (requested && !components.includes(requested))) throw Error(`${requested ?? sha}: 탐색할 스토리가 없습니다. 가능한 대상: ${components.join(', ')}`);
  let targets = components;
  let since: string | undefined;
  await mkdir(base, {recursive:true});
  if (requested) targets = [requested];
  else if (values.since) {
    since = await revision(values.since);
    const changed = (await git('diff','--name-only',since,sha,'--','src','panda.config.ts','bun.lock','package.json')).split('\n').filter(Boolean);
    if (!changed.some(file => !components.some(name => file.startsWith(`src/components/${name}/`)))) {
      targets = components.filter(name => changed.some(file => file.startsWith(`src/components/${name}/`)));
    }
    if (!targets.length) { console.log('변경된 스토리 대상 없음'); return; }
  } else if (!values.all) {
    const dirs = await readdir(base);
    const times = await Promise.all(components.map(async name => dirs.includes(name) ? (await readdir(join(base, name))).sort().at(-1) ?? '' : ''));
    targets = [components[times.indexOf([...times].sort()[0])]];
  }
  const profiles: Profile[] = values.matrix ? matrix : [{...desktop, engine: engine as Profile['engine'], persona: persona as Profile['persona'],
    ...(persona === 'touch' && {width: 390, height: 844}), ...(values.contrast && {contrast: 'more'}),
    ...(values['reduce-motion'] && {reducedMotion: 'reduce'})}];
  for (const component of targets) {
    const captured = new Date().toISOString();
    const directory = join(base, component);
    await mkdir(directory,{recursive:true});
    const history = await historyAt(directory);
    const folder = join(directory, `${captured.replaceAll(':','-')}-${randomUUID()}`);
    await mkdir(folder, {mode:0o700});
    const write = (file: string, body: string) => writeFile(join(folder, file), body, {flag:'wx',mode:0o600});
    console.log(`${component} · ${sha} · ${folder}`);
    try {
      const runs = (await withBrowserSessions(repo, sha, component, worker, profiles.length, (exchange, index) =>
        exploreBrowser(exchange, {component, profile: profiles[index], steps, story: values.story, history, mode: mode as Mode, plan}))).flat();
      const current = runs.map(historyOf);
      const paths = current.filter(item => item.complete);
      const changes = compareHistory(history, current);
      const report = {title: `DaleUI · ${component}`, basis: 'reference', component, sha, since, captured, mode,
        model: mode === 'robot' ? null : planModel(), runs, changes};
      await write('report.json', JSON.stringify(report));
      if (paths.length) await write(`${component}.spec.mjs`, compileTest(worker, {component, sha, paths}));
      await write('history.json', JSON.stringify(current));
      for (const run of runs) {
        console.log(`${run.name}: ${run.classification}, ${run.steps.length}단계, 모델 ${run.modelCalls}회, 미탐색 ${run.missedBranches.length}개`);
        for (const step of run.steps) if (step.status === 'error' || step.status === 'fail') console.error(`${step.action}: ${step.actual}`);
        if (run.classification !== 'passed') process.exitCode = 1;
      }
    } catch (error) {
      const message = String(error).slice(-2000);
      await write('error.json', JSON.stringify({component, sha, captured, message}));
      console.error(message);
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) main().catch(error => {console.error(error.message); process.exitCode = 1;});
