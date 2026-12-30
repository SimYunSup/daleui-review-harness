import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import type {Mode, Profile} from './browser-explore';
import {compileTest, parseSuite} from './browser-history';
import {browserTargets, desktop, runBrowserTarget} from './browser-runner';
import {command} from './runtime';
import {runSnapshotProbe, storyApp} from './sandbox';
const matrix: Profile[] = [
  {...desktop, engine: 'chromium', persona: 'keyboard'},
  {...desktop, engine: 'firefox', persona: 'mouse', contrast: 'more'},
  {...desktop, engine: 'webkit', persona: 'touch', width: 390, height: 844, reducedMotion: 'reduce'},
];
const usage = `bun run explore:browser [Component] [--ref REF] [--story Export] [--mode agent|hybrid|robot] [--steps 1..32]
    [--matrix | --engine chromium|firefox|webkit --persona keyboard|mouse|touch --contrast --reduce-motion]
    [--all | --since REF]
bun run explore:browser --replay FILE.spec.mjs [--ref REF]`;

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
  const revision = (ref: string) => command('git', ['-C', repo, 'rev-parse','--verify','--end-of-options',`${ref}^{commit}`]);
  if (values.replay) {
    const worker = await Bun.file(join(root, 'probes/browser/worker.mjs')).text();
    const suite = parseSuite(await Bun.file(values.replay).text());
    const target = await revision(values.ref ?? suite.sha);
    console.log(`Playwright · ${suite.component} · ${target}`);
    console.log(await runSnapshotProbe(repo, target, await storyApp(suite.component), compileTest(worker, suite)));
    return;
  }
  const sha = await revision(values.ref ?? 'HEAD');
  const since = values.since ? await revision(values.since) : undefined;
  const targets = await browserTargets(repo, sha, base, {requested, since, all: values.all});
  if (!targets.length) { console.log('변경된 스토리 대상 없음'); return; }
  const profiles: Profile[] = values.matrix ? matrix : [{...desktop, engine: engine as Profile['engine'], persona: persona as Profile['persona'],
    ...(persona === 'touch' && {width: 390, height: 844}), ...(values.contrast && {contrast: 'more'}),
    ...(values['reduce-motion'] && {reducedMotion: 'reduce'})}];
  for (const component of targets) {
    try {
      const {runs} = await runBrowserTarget({repo, sha, base, component, profiles, steps, story: values.story, since, mode: mode as Mode});
      for (const run of runs) {
        console.log(`${run.name}: ${run.classification}, ${run.steps.length}단계, 모델 ${run.modelCalls}회, 미탐색 ${run.missedBranches.length}개`);
        for (const step of run.steps) if (step.status === 'error' || step.status === 'fail') console.error(`${step.action}: ${step.actual}`);
        if (run.classification !== 'passed') process.exitCode = 1;
      }
    } catch (error) {
      console.error(String(error).slice(-2000));
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) main().catch(error => {console.error(error.message); process.exitCode = 1;});
