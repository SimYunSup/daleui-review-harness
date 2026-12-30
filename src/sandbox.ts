import {createHash, randomUUID} from 'node:crypto';
import type * as Fs from 'node:fs';
import type * as Path from 'node:path';
import type {RunOptions, RunResult} from './types';
import {instrument, observations} from './behavior';

// Each execution gets a private git snapshot: no .git, host mounts or host env.
// Only the default-branch sweeps share a pre-install; PRs and manual runs never use it.
// Only dependency installation has network access. Code runs with --network none.

const IMAGE = 'oven/bun:1.3.14-slim';
const PLAYWRIGHT = '1.57.0';
const PLAYWRIGHT_IMAGE = `mcr.microsoft.com/playwright:v${PLAYWRIGHT}-noble`;
const MIB = 1024 * 1024;
const MINUTE = 60_000;
/** Exit code harness scripts use for an assertion-level failure (vs. any other non-zero = setup error). */
const FAIL = 10;
/** Exit code harness scripts use when the snapshot cannot be prepared for checking. */
const SETUP = 97;
const LOG_CHARS = 120_000;
const SOURCE_BYTES = 256 * 1024;
const MAX_FILES = 200;
const LIMITS = [
  '--cpus', '2', '--memory', '4g', '--memory-swap', '4g', '--pids-limit', '1024',
  '--read-only', '--tmpfs', '/tmp:rw,exec,nosuid,size=2g',
  '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
];
const ENV = {
  HOME: '/home/bun', TMPDIR: '/tmp', CI: 'true', NO_COLOR: '1', FORCE_COLOR: '0', DO_NOT_TRACK: '1',
  STORYBOOK_DISABLE_TELEMETRY: '1', TZ: 'UTC', LANG: 'C.UTF-8',
};

const EXTRACT = 'set -eu; mkdir -p /home/bun/repo /home/bun/out; exec tar -x --no-same-owner -C /home/bun/repo -f -';
const INSTALL = `set -eu
cd "$1/repo"
shift
test -f bun.lock || test -f bun.lockb || { echo 'harness: snapshot has no bun lockfile' >&2; exit ${SETUP}; }
exec bun install --frozen-lockfile --ignore-scripts --no-progress "$@"`;
const CODEGEN = `if [ -x node_modules/.bin/panda ]; then node_modules/.bin/panda codegen || STEP_FAILED 'panda codegen failed'; fi`;
const TESTS = `set -u
cd /home/bun/repo
STEP_FAILED() { echo "harness: $1" >&2; exit ${SETUP}; }
gen=$1; independent=$2; shift 2
if [ -n "$gen" ]; then
  [ -d "$(dirname "$gen")" ] || STEP_FAILED "component directory $(dirname "$gen") does not exist"
  [ ! -e "$gen" ] && [ ! -L "$gen" ] || STEP_FAILED "reserved harness test path already exists"
  cat > "$gen" || STEP_FAILED "could not write harness test"
fi
for f in "$@"; do [ -f "$f" ] || STEP_FAILED "test file $f does not exist"; done
${CODEGEN}
[ -x node_modules/.bin/vitest ] || STEP_FAILED 'vitest is not installed'
if [ "$independent" = yes ]; then
  cat > /home/bun/out/harness.vitest.mjs <<'CONFIG' || STEP_FAILED "could not write harness config"
export default {
  envFile: false,
  esbuild: { jsx: 'automatic', tsconfigRaw: {} },
  test: {
    environment: 'happy-dom',
    globals: true,
    setupFiles: ['@testing-library/jest-dom/vitest'],
    include: ['src/components/*/*.harness.test.tsx'],
  },
};
CONFIG
  set -- --config /home/bun/out/harness.vitest.mjs "$@"
fi
exec node_modules/.bin/vitest run --reporter=default --reporter=json --outputFile.json=/home/bun/out/vitest.json \${gen:+"$gen"} "$@"`;
const BUILD = `set -u
cd /home/bun/repo
STEP_FAILED() { echo "harness: $1" >&2; exit ${FAIL}; }
${CODEGEN}
bun run build || STEP_FAILED 'build failed'
rm -rf /home/bun/pkg && mkdir /home/bun/pkg
bun pm pack --ignore-scripts --destination /home/bun/pkg || STEP_FAILED 'pack failed'`;
const CONSUMER_INSTALL = `set -eu
rm -rf /home/bun/consumer
cd /tmp && bun -e "$1"
cd /home/bun/consumer && exec bun install --ignore-scripts --no-progress`;
const VERIFY = `set -u
cd /home/bun/consumer
bun -e "$1"; code=$?
if [ $code -ne 0 ] && [ $code -ne ${FAIL} ]; then exit $code; fi
node_modules/.bin/tsc -p tsconfig.json --pretty false || { echo 'harness: consumer type check failed' >&2; code=${FAIL}; }
exit $code`;
const LIGHT = 'set -eu; cd /tmp; exec bun -e "$1"';

type Status = RunResult['status'];
type Verdict = Omit<RunResult, 'log'> & {reason: string};
interface Outcome { code: number; stdout: string; output: string; timedOut: boolean; overflow: boolean; seconds: number }
interface Deps {
  fs: typeof Fs;
  path: typeof Path;
  resolve(spec: string, from: string): string;
  load(file: string): Promise<Record<string, unknown>>;
}
interface Phase {
  network?: boolean;
  playwright?: true;
  mounts: string[];
  args?: string[];
  stdin?: ReadableStream<Uint8Array> | Blob;
  timeoutMs: number;
  limit?: number;
  quiet?: boolean;
}

/** Manual evidence only: the app and assertions come from the harness, never the PR. */
export async function runBrowserProbe(dependencies: Record<string, string>, app: string, probe: string): Promise<RunResult> {
  const box = new Sandbox();
  try {
    const work = await box.volume();
    const mounts = [`${work}:/home/bun`];
    const phase = (step: string, script: string, options: Partial<Phase> = {}) =>
      box.phase(step, `set -eu; cd /home/bun; ${script}`, {mounts, timeoutMs: 2 * MINUTE, ...options});
    const manifest = JSON.stringify({private: true, type: 'module', dependencies: {...dependencies, playwright: PLAYWRIGHT}});
    for (const [step, script, options] of [
      ['manifest', 'cat > package.json', {stdin: new Blob([manifest])}],
      ['install', 'bun install --ignore-scripts --no-progress', {network: true}],
      ['bundle', 'cat > app.tsx; NODE_ENV=development bun build app.tsx --outfile app.js --target browser', {stdin: new Blob([app])}],
      ['chromium', 'node --input-type=module -', {stdin: new Blob([probe]), playwright: true}],
    ] satisfies [string, string, Partial<Phase>][]) {
      const outcome = await phase(step, script, options);
      if (!ok(outcome)) return box.result(error(describe(step, outcome)));
    }
    return box.result({status: 'pass', reason: 'Chromium observations collected'});
  } catch (e) {
    return box.result(error(e instanceof Error ? e.message : String(e)));
  } finally {
    await box.dispose();
  }
}

export async function run(repo: string, sha: string, options: RunOptions, seed?: ExplorationSnapshot): Promise<RunResult> {
  const invalid = validate(sha, options);
  if (invalid) return {status: 'error', log: `error: ${invalid}`};
  const box = new Sandbox();
  try {
    const verdict = await check(box, repo, sha, options, seed);
    return box.result(verdict);
  } catch (e) {
    return box.result({status: 'error', reason: e instanceof Error ? e.message : String(e)});
  } finally {
    await box.dispose();
  }
}

async function snapshot(box: Sandbox, repo: string, sha: string): Promise<string> {
  const known = await exec(['git', '-C', repo, 'cat-file', '-e', `${sha}^{commit}`], {timeoutMs: MINUTE, limit: MIB});
  if (known.code !== 0) throw Error(`commit ${sha} is not available in ${repo}`);
  const work = await box.volume();
  const repoMount = [`${work}:/home/bun`];
  const git = Bun.spawn(['git', '-C', repo, 'archive', '--format=tar', sha], {stdout: 'pipe', stderr: 'pipe', windowsHide: true});
  const gitErr = new Response(git.stderr).text();
  const extract = await box.phase('snapshot', EXTRACT, {mounts: repoMount, stdin: git.stdout, timeoutMs: 5 * MINUTE});
  if (!ok(extract)) git.kill();
  const archived = await git.exited;
  if (archived !== 0) throw Error(`git archive exited ${archived}: ${(await gitErr).trim()}`);
  if (!ok(extract)) throw Error(describe('snapshot extraction', extract));
  return work;
}

export interface ExplorationSnapshot {
  readonly repo: string;
  readonly sha: string;
  readonly volume: string;
  readonly installMs: number;
}

async function prepareExploration(box: Sandbox, repo: string, sha: string): Promise<ExplorationSnapshot> {
  if (!FULL_SHA.test(sha)) throw Error('Expected a pinned exploration commit');
  const volume = await snapshot(box, repo, sha);
  // Only the frozen, script-free installer can see this project's package cache.
  // Copy files across volumes so even a writable test cannot change cached packages.
  const cache = `daleui-explore-bun-${createHash('sha256').update(repo).digest('hex').slice(0, 16)}`;
  const install = await box.phase('install', INSTALL, {
    mounts: [`${volume}:/mnt/work`, `${cache}:/home/bun`], network: true, timeoutMs: 2 * MINUTE,
    args: ['/mnt/work', '--backend=copyfile', '--network-concurrency=16'],
  });
  if (!ok(install)) throw Error(box.result(error(describe('exploration dependency install', install))).log);
  return {repo, sha, volume, installMs: Math.round(install.seconds * 1000)};
}

// Overlapping browser and Vitest sweeps can use one install. Release the seed as
// soon as its last reader leaves, including when preparation or a sweep failed.
const preparing = new Map<string, {box: Sandbox; ready: Promise<ExplorationSnapshot>; readers: number}>();
export async function withExplorationSnapshot<T>(repo: string, sha: string, work: (seed: ExplorationSnapshot) => Promise<T>): Promise<T> {
  const key = `${repo}\0${sha}`;
  let entry = preparing.get(key);
  if (!entry) {
    const box = new Sandbox();
    entry = {box, ready: prepareExploration(box, repo, sha), readers: 0};
    preparing.set(key, entry);
  }
  entry.readers++;
  try {
    return await work(await entry.ready);
  } finally {
    if (--entry.readers === 0) {
      preparing.delete(key);
      await entry.box.dispose();
    }
  }
}

async function installedSnapshot(box: Sandbox, repo: string, sha: string, seed?: ExplorationSnapshot) {
  if (seed) {
    if (seed.repo !== repo || seed.sha !== sha) throw Error('Exploration snapshot revision mismatch');
    const volume = await box.volume();
    // Mount the seed only for the copy. Preserve relative links and use CoW when supported.
    const copy = await box.phase('copy', 'set -eu; mkdir -p /home/bun/out; cp -a --reflink=auto /mnt/seed/repo /home/bun/repo', {
      mounts: [`${seed.volume}:/mnt/seed:ro`, `${volume}:/home/bun`], timeoutMs: MINUTE,
    });
    if (!ok(copy)) throw Error(describe('exploration snapshot copy', copy));
    return volume;
  }
  const volume = await snapshot(box, repo, sha);
  const install = await box.phase('install', INSTALL, {
    mounts: [`${volume}:/home/bun`], args: ['/home/bun'], network: true, timeoutMs: 15 * MINUTE,
  });
  if (!ok(install)) throw Error(describe('locked dependency install', install));
  return volume;
}
/** A portable Storybook entry point for both exploration and exported replays. */
export async function storyApp(component: string): Promise<string> {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(component)) throw Error('invalid component name');
  const template = await Bun.file(new URL('../probes/browser/app.tsx', import.meta.url)).text();
  return template.replace('harness:COMPONENT.stories.tsx', `harness:${component}.stories.tsx`);
}

// Resolve stories by filename inside the archive and process DaleUI's SVG
// component imports with the same locked SVGR transform used by Vite.
const BUNDLE_APP = String.raw`
import {resolve} from 'node:path';
await Bun.build({
  entrypoints: ['./harness-app.tsx'], target: 'browser', format: 'iife',
  outdir: '/home/bun/out', naming: {entry: 'app.js'},
  plugins: [{name: 'daleui', setup(build) {
    build.onResolve({filter: /^harness:/}, ({path}) => {
      const filename = path.slice('harness:'.length);
      const paths = [...new Bun.Glob('src/**/' + filename).scanSync()];
      if (paths.length !== 1) throw Error('Expected one ' + filename + ' in src, found ' + paths.length);
      return {path: resolve(paths[0])};
    });
    build.onResolve({filter: /\.svg\?react$/}, ({path, resolveDir}) => ({
      path: resolve(resolveDir, path.slice(0, -6)), namespace: 'svgr',
    }));
    build.onLoad({filter: /\.svg$/, namespace: 'svgr'}, async ({path}) => {
      // Only snapshots that import SVG components need to have the SVGR plugin installed.
      const {transform} = await import('@svgr/core');
      const contents = await transform(await Bun.file(path).text(), {plugins: ['@svgr/plugin-jsx']}, {filePath: path});
      return {contents, loader: 'jsx'};
    });
  }}],
});`;

// Reference-only browser evidence uses the snapshot's dependencies and real Panda styles.
async function withSnapshotApp<T>(repo: string, sha: string, app: string,
  work: (box: Sandbox, mounts: string[]) => Promise<T>, seed?: ExplorationSnapshot): Promise<T> {
  if (!FULL_SHA.test(sha)) throw Error('sha must be a full lowercase commit id');
  const box = new Sandbox();
  try {
    const mounts = [`${await installedSnapshot(box, repo, sha, seed)}:/home/bun`];
    const bundle = await box.phase('bundle', `set -eu
cd /home/bun/repo
STEP_FAILED() { echo "harness: $1" >&2; exit ${SETUP}; }
${CODEGEN}
node_modules/.bin/panda cssgen --outfile /home/bun/out/app.css
set -C
cat > harness-app.tsx
NODE_ENV=development bun -e "$1"`, {
      mounts, args: [BUNDLE_APP], stdin: new Blob([app]), timeoutMs: 2 * MINUTE,
    });
    if (!ok(bundle)) throw Error(describe('browser bundle', bundle));
    return await work(box, mounts.map(m => `${m}:ro`));
  } catch (e) {
    throw Error(box.result(error(e instanceof Error ? e.message : String(e))).log);
  } finally {
    await box.dispose();
  }
}

const BROWSER_CWD = 'set -eu; export HOME=/tmp; cd /home/bun/repo';

export async function runSnapshotProbe(repo: string, sha: string, app: string, probe: string): Promise<string> {
  return withSnapshotApp(repo, sha, app, async (box, mounts) => {
    const browser = await box.phase('playwright', `${BROWSER_CWD}; exec node --input-type=module -`, {
      mounts, playwright: true, stdin: new Blob([probe]), timeoutMs: 2 * MINUTE, quiet: true,
    });
    if (!ok(browser)) throw Error(describe('Playwright', browser));
    return browser.stdout;
  });
}

type BrowserWork<T> = (exchange: (command: unknown) => Promise<unknown>, index: number) => Promise<T>;

/** One build, one independent networkless Playwright container per serial command stream. */
export async function withBrowserSessions<T>(repo: string, sha: string, component: string, worker: string,
  count: number, work: BrowserWork<T>, seed?: ExplorationSnapshot): Promise<T[]> {
  if (!Number.isInteger(count) || count < 1 || count > 3) throw Error('expected 1–3 browser sessions');
  const bytes = Buffer.byteLength(worker);
  if (!bytes || bytes > 120 * 1024 || worker.includes('\0')) throw Error('invalid browser worker source');
  return withSnapshotApp(repo, sha, await storyApp(component), async (box, mounts) => {
    // Send exact-length source before JSONL: no host shell, Windows argv length
    // limit, or writable worker file in the snapshot. Node resolves imports from cwd.
    const script = `${BROWSER_CWD}; worker=$(head -c "$1"); exec node --input-type=module -e "$worker"`;
    const lanes = Array.from({length: count}, (_, index) => {
      const {argv} = box.command(`browser-${index}`, script, {mounts, playwright: true, args: [String(bytes)]}, true);
      return browserSession(argv, worker, index, work);
    });
    const results = await Promise.allSettled(lanes);
    return results.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
  }, seed);
}

async function browserSession<T>(argv: string[], worker: string, index: number, work: BrowserWork<T>): Promise<T> {
  const proc = Bun.spawn(argv, {stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', windowsHide: true});
  const reader = proc.stdout.getReader();
  const deadline = Promise.withResolvers<never>();
  const timer = setTimeout(() => deadline.reject(Error('browser session timed out')), 15 * MINUTE);
  let busy = false;
  const stderr = async () => {
    const log: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of proc.stderr) {
      bytes += chunk.byteLength;
      if (bytes > 64 * 1024) throw Error('browser worker exceeded stderr limit');
      log.push(chunk);
    }
    return tail(clean(Buffer.concat(log).toString()), 4_000);
  };
  const errors = stderr();
  errors.catch(deadline.reject);
  const exchange = async (command: unknown): Promise<unknown> => {
    if (busy) throw Error('browser exchanges must be serial');
    const json = JSON.stringify(command);
    if (!json || Buffer.byteLength(json) > SOURCE_BYTES) throw Error('invalid or oversized browser command');
    busy = true;
    const timeout = setTimeout(() => deadline.reject(Error('browser exchange timed out')), MINUTE);
    try {
      await proc.stdin.write(json + '\n');
      await proc.stdin.flush();
      const decoder = new TextDecoder('utf-8', {fatal: true});
      let bytes = 0, line = '';
      for (;;) {
        const {value, done} = await reader.read();
        if (done) throw Error(`browser worker closed stdout: ${await errors}`);
        bytes += value.byteLength;
        if (bytes > 8 * MIB) throw Error('browser response exceeded 8 MiB');
        const end = value.indexOf(10);
        line += decoder.decode(value, {stream: end < 0});
        if (end < 0) continue;
        if (end !== value.length - 1) throw Error('expected one browser response per command');
        try { return JSON.parse(line); }
        catch { throw Error('invalid browser response JSON'); }
      }
    } finally {
      clearTimeout(timeout);
      busy = false;
    }
  };
  const start = async () => {
    await proc.stdin.write(worker);
    return work(exchange, index);
  };
  try {
    return await Promise.race([start(), deadline.promise]);
  } finally {
    clearTimeout(timer);
    const kill = setTimeout(() => proc.kill(), 2_000);
    try {
      await proc.stdin.end();
      await proc.exited;
    } finally {
      clearTimeout(kill);
    }
  }
}

async function check(box: Sandbox, repo: string, sha: string, options: RunOptions, seed?: ExplorationSnapshot): Promise<Verdict> {
  const mode = options.mode ?? 'tests';
  const work = mode === 'light' ? await snapshot(box, repo, sha) : await installedSnapshot(box, repo, sha, seed);
  const repoMount = [`${work}:/home/bun`];
  if (mode === 'light') {
    const light = await box.phase('markdown-links', LIGHT, {
      mounts: repoMount, timeoutMs: 3 * MINUTE,
      args: [program(lightMain, {root: '/home/bun/repo', fail: FAIL, files:options.files}, [checkMarkdownLinks])],
    });
    return byExit(light, 'local Markdown links');
  }

  if (mode === 'tests') {
    const gen = options.source !== undefined ? `src/components/${options.component}/${options.component}.harness.test.tsx` : '';
    const marker = options.source && /\bdale(?:State|Input)\s*\(/.test(options.source) ? `daleui:${randomUUID()}:` : '';
    const source = options.source === undefined ? undefined : new Blob([marker ? instrument(options.source, marker) : options.source]);
    const tests = await box.phase('vitest', TESTS, {
      mounts: repoMount, args: [gen, options.independent ? 'yes' : 'no', ...(options.files ?? [])], stdin: source, timeoutMs: 15 * MINUTE, limit: 8 * MIB,
    });
    if (tests.timedOut || tests.overflow || tests.code === SETUP) return error(describe('test run', tests));
    const report = await box.phase('vitest-report', 'exec cat /home/bun/out/vitest.json', {
      mounts: repoMount, timeoutMs: MINUTE, limit: 64 * MIB, quiet: true,
    });
    let parsed: unknown;
    try { parsed = JSON.parse(report.stdout); } catch { parsed = undefined; }
    const verdict = classifyVitest(parsed, tests.code);
    if (marker) verdict.observations = observations(tests.stdout, marker);
    return verdict;
  }

  const build = await box.phase('build-pack', BUILD, {mounts: repoMount, timeoutMs: 15 * MINUTE, limit: 8 * MIB});
  if (!ok(build)) return build.code === FAIL && !build.timedOut && !build.overflow ? {status: 'fail', reason: 'build or pack failed'} : error(describe('build', build));
  const out = await box.volume();
  const consumer = await box.phase('consumer-install', CONSUMER_INSTALL, {
    mounts: [`${out}:/home/bun`, `${work}:/mnt/build:ro`], network: true, timeoutMs: 10 * MINUTE,
    args: [program(makeConsumer, {build: '/mnt/build/repo', pkgDir: '/mnt/build/pkg', consumer: '/home/bun/consumer'})],
  });
  if (!ok(consumer)) return error(describe('consumer install', consumer));
  const verify = await box.phase('consumer-verify', VERIFY, {
    mounts: [`${out}:/home/bun`], timeoutMs: 5 * MINUTE,
    args: [program(verifyPackage, {consumer: '/home/bun/consumer', fail: FAIL})],
  });
  return byExit(verify, 'packed exports, CSS and types');
}

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function validate(sha: string, options: RunOptions): string | undefined {
  if (!FULL_SHA.test(sha)) return 'sha must be a full lowercase commit id';
  const mode = options.mode ?? 'tests';
  if (!['tests', 'release', 'light'].includes(mode)) return `unknown mode ${String(mode)}`;
  const {source, component, files, independent} = options;
  if (independent && (mode !== 'tests' || source === undefined)) return 'independent config requires a harness test';
  if (mode === 'release') return source !== undefined || component !== undefined || files !== undefined ? 'release accepts no test selectors' : undefined;
  if (mode === 'light') return source !== undefined || component !== undefined || files?.some(f=>!f.endsWith('.md')||f.split('/').includes('..')) ? 'light accepts relative markdown files only' : undefined;
  if ((source !== undefined && !component) || (component !== undefined && source === undefined && !files?.length)) return 'generated source requires a component, existing tests require file selectors';
  if (source !== undefined && files !== undefined) return 'use either a generated test (source+component) or files, not both';
  if (component !== undefined && !/^[A-Z][A-Za-z0-9]*$/.test(component)) return `invalid component name ${JSON.stringify(component)}`;
  if (source !== undefined && (!source.trim() || Buffer.byteLength(source) > SOURCE_BYTES)) return `source must be non-empty and at most ${SOURCE_BYTES} bytes`;
  if (files !== undefined) {
    if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) return `files must list 1–${MAX_FILES} test files`;
    for (const file of files) {
      const parts = typeof file === 'string' ? file.split('/') : [];
      if (!parts.length || !/^[A-Za-z0-9_@.\-/]+$/.test(file) || file.startsWith('-') || parts.some(p => p === '' || p === '.' || p === '..')
        || !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)) return `invalid test file path ${JSON.stringify(file)}`;
    }
  }
  return undefined;
}

class Sandbox {
  private readonly id = `daleui-sbx-${randomUUID().slice(0, 12)}`;
  private readonly containers: string[] = [];
  private readonly volumes: string[] = [];
  private readonly sections: string[] = [];

  async volume(): Promise<string> {
    const name = `${this.id}-v${this.volumes.length}`;
    this.volumes.push(name);
    const made = await exec(['docker', 'volume', 'create', '--label', 'daleui-harness=1', name], {timeoutMs: MINUTE, limit: MIB});
    if (made.code !== 0) throw new Error(`docker volume create failed: ${made.output.trim()}`);
    return name;
  }

  command(step: string, script: string, p: Pick<Phase, 'mounts' | 'network' | 'playwright' | 'args'>, interactive: boolean) {
    const name = `${this.id}-${step}`;
    this.containers.push(name);
    const argv = [
      'docker', 'run', '--rm', '--name', name, '--label', 'daleui-harness=1', '--network', p.network ? 'bridge' : 'none',
      ...LIMITS, ...(p.playwright ? ['--user', '1000:1000', '--init', '--shm-size', '512m'] : ['--user', 'bun']),
      ...p.mounts.flatMap(m => ['-v', m]), '-w', '/tmp',
      ...Object.entries(ENV).flatMap(([k, v]) => ['-e', `${k}=${v}`]), ...(interactive ? ['-i'] : []),
      p.playwright ? PLAYWRIGHT_IMAGE : IMAGE, 'sh', '-c', script, 'sh', ...(p.args ?? []),
    ];
    return {name, argv};
  }

  async phase(step: string, script: string, p: Phase): Promise<Outcome> {
    const {name, argv} = this.command(step, script, p, !!p.stdin);
    const outcome = await exec(argv, {
      stdin: p.stdin, timeoutMs: p.timeoutMs, limit: p.limit ?? 4 * MIB,
      onAbort: () => exec(['docker', 'rm', '-f', name], {timeoutMs: MINUTE, limit: MIB}),
    });
    const flags = [outcome.timedOut && 'TIMEOUT', outcome.overflow && 'OUTPUT LIMIT'].filter(Boolean).join(' ');
    const body = p.quiet && ok(outcome) ? '' : tail(clean(outcome.output), ok(outcome) ? 4_000 : 30_000);
    this.sections.push(`### ${step}: exit ${outcome.code} in ${outcome.seconds.toFixed(1)}s ${flags}\n${body}`.trimEnd());
    return outcome;
  }

  result({status, reason, failureId, observations}: Verdict): RunResult {
    const head = `${status}: ${reason}`;
    const rest = this.sections.join('\n\n');
    return {status, log: rest ? `${head}\n\n${tail(rest, LOG_CHARS)}` : head, ...(failureId && {failureId}), ...(observations && {observations})};
  }

  async dispose(): Promise<void> {
    const quiet = {timeoutMs: 2 * MINUTE, limit: MIB};
    if (this.containers.length) await exec(['docker', 'rm', '-f', ...this.containers], quiet).catch(() => undefined);
    if (this.volumes.length) await exec(['docker', 'volume', 'rm', '-f', ...this.volumes], quiet).catch(() => undefined);
  }
}

async function exec(argv: string[], o: {stdin?: ReadableStream<Uint8Array> | Blob; timeoutMs: number; limit: number; onAbort?: () => Promise<unknown>}): Promise<Outcome> {
  const started = performance.now();
  const proc = Bun.spawn(argv, {stdin: o.stdin ?? 'ignore', stdout: 'pipe', stderr: 'pipe', windowsHide: true});
  const all: Uint8Array[] = [], out: Uint8Array[] = [];
  let bytes = 0, reason: 'timeout' | 'overflow' | undefined, aborted: Promise<unknown> | undefined;
  const abort = (why: 'timeout' | 'overflow') => {
    if (reason) return;
    reason = why;
    aborted = o.onAbort?.();
    proc.kill();
  };
  const timer = setTimeout(abort, o.timeoutMs, 'timeout');
  const pump = async (stream: ReadableStream<Uint8Array>, own?: Uint8Array[]) => {
    for await (const chunk of stream) {
      bytes += chunk.byteLength;
      if (bytes > o.limit) { abort('overflow'); continue; }
      all.push(chunk);
      own?.push(chunk);
    }
  };
  let code: number;
  try {
    await Promise.all([pump(proc.stdout, out), pump(proc.stderr)]);
    code = await proc.exited;
  } finally {
    clearTimeout(timer);
  }
  await aborted;
  const text = (chunks: Uint8Array[]) => new TextDecoder().decode(Buffer.concat(chunks));
  return {code, stdout: text(out), output: text(all), timedOut: reason === 'timeout', overflow: reason === 'overflow', seconds: (performance.now() - started) / 1000};
}

const ok = (o: Outcome) => o.code === 0 && !o.timedOut && !o.overflow;
const error = (reason: string): Verdict => ({status: 'error', reason});
const clean = (s: string) => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const tail = (s: string, n: number) => s.length <= n ? s : `…[${s.length - n} chars omitted]\n${s.slice(-n)}`;

function describe(what: string, o: Outcome): string {
  if (o.timedOut) return `${what} timed out`;
  if (o.overflow) return `${what} exceeded the output limit`;
  return `${what} failed (exit ${o.code})`;
}

function byExit(o: Outcome, what: string): Verdict {
  if (ok(o)) return {status: 'pass', reason: `${what}: ok`};
  if (o.code === FAIL && !o.timedOut && !o.overflow) return {status: 'fail', reason: `${what}: check failed`};
  return error(describe(what, o));
}

/** Source of a `bun -e` program: helper declarations, then `entry(deps, args)` whose return value is the exit code. */
function program(entry: {toString(): string}, args: Record<string, unknown>, helpers: {toString(): string}[] = []): string {
  return `${helpers.join('\n')}
const main = ${entry};
const fs = require('node:fs'), path = require('node:path');
Promise.resolve()
  .then(() => main({fs, path, resolve: (s, d) => Bun.resolveSync(s, d), load: p => import(p)}, ${JSON.stringify(args)}))
  .then(code => process.exit(code), e => { console.error(e && e.stack || e); process.exit(1); });`;
}

interface VitestAssertion { fullName?: string; title?: string; status?: string; failureMessages?: string[] }
interface VitestFile { name?: string; status?: string; message?: string; assertionResults?: VitestAssertion[] }

/** Assertion failures → fail; files that crash outside tests, empty runs, or unexplained exits → error. */
export function classifyVitest(report: unknown, exitCode: number): Verdict {
  const files = report && typeof report === 'object' && 'testResults' in report ? report.testResults : undefined;
  if (!Array.isArray(files)) return error(`vitest produced no JSON report (exit ${exitCode})`);
  if (!files.length) return error('vitest collected no test files');
  const results: VitestFile[] = files;
  const name = (f: VitestFile) => (f.name ?? '?').replace(/^\/home\/bun\/repo\//, '');
  const first = (s: string | undefined) => tail(clean(s ?? '').trim().split('\n').slice(0, 6).join('\n'), 600);
  const tests = results.flatMap(f => (f.assertionResults ?? []).map(a => ({file: name(f), a})));
  const failed = tests.filter(t => t.a.status === 'failed');
  const crashed = results.filter(f => f.status === 'failed' && !(f.assertionResults ?? []).some(a => a.status === 'failed'));
  if (crashed.length) return error(`${crashed.length} test file(s) failed outside any test:\n${crashed.map(f => `- ${name(f)}: ${first(f.message)}`).join('\n')}`);
  if (failed.length) {
    const label = (t: typeof failed[number]) => t.a.fullName ?? t.a.title ?? '?';
    const normalize = (s: string) => clean(s).split('\n')
      .filter(line => !/^\s+at\s/.test(line))
      .join(' ').replace(/:_[rR]_[\da-z]+_:|:[rR][\da-z]+:|«[rR][\da-z]+»/g, '<id>').replace(/\s+/g, ' ').trim();
    // Identity is independent of reporter ordering and of incidental stack frames.
    const failureId = JSON.stringify(failed.map(t =>
      JSON.stringify([t.file, label(t), (t.a.failureMessages ?? []).map(normalize).sort()])).sort());
    return {status: 'fail', failureId, reason: `${failed.length} of ${tests.length} test(s) failed:\n${failed.map(t => `- ${t.file} › ${label(t)}: ${first(t.a.failureMessages?.[0])}`).join('\n')}`};
  }
  if (!tests.length) return error('vitest ran no tests');
  if (exitCode !== 0) return error(`vitest exited ${exitCode} although no test failed (unhandled error or threshold)`);
  const passed = tests.filter(t => t.a.status === 'passed').length;
  if (!passed) return error('vitest skipped all tests');
  return {status: 'pass', reason: `${passed} passed, ${tests.length - passed} skipped in ${results.length} file(s)`};
}

/** Broken local links in *.md files: missing targets, targets outside `root`, and unknown heading anchors in .md targets. */
export function checkMarkdownLinks(fs: typeof Fs, path: typeof Path, root: string, selected?: string[]): {files: number; links: number; broken: string[]} {
  const markdown: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.md$/i.test(entry.name)) markdown.push(full);
    }
  };
  if(selected){for(const file of selected){const full=path.join(root,file);if(fs.existsSync(full)&&fs.lstatSync(full).isFile())markdown.push(full);}} else walk(root);
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  // Lines with HTML comments blanked and fenced code emptied, so line numbers stay stable.
  const prose = (file: string): string[] => {
    let fence = '';
    return fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, blank).split('\n').map(line => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker && marker[0] === fence[0] && marker.length >= fence.length && /^\s*[`~]+\s*$/.test(line)) fence = '';
        return '';
      }
      if (marker) { fence = marker; return ''; }
      return line;
    });
  };
  const anchors = new Map<string, Set<string>>();
  const anchorsOf = (file: string): Set<string> => {
    const known = anchors.get(file);
    if (known) return known;
    const set = new Set<string>(), seen = new Map<string, number>();
    const lines = prose(file);
    lines.forEach((line, i) => {
      const atx = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line)?.[1];
      const setext = line.trim() && /^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[i + 1] ?? '') && !/^ {0,3}(?:[-*+>#|]|\d+[.)])/.test(line) ? line.trim() : undefined;
      const heading = atx ?? setext;
      if (heading !== undefined) {
        const text = heading.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/[*~`]/g, '').trim();
        const slug = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
        const n = seen.get(slug) ?? 0;
        seen.set(slug, n + 1);
        set.add(n ? `${slug}-${n}` : slug);
      }
      for (const m of line.matchAll(/<a\s[^>]*?(?:id|name)\s*=\s*["']([^"']+)["']/gi)) set.add(m[1].toLowerCase());
    });
    anchors.set(file, set);
    return set;
  };
  const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
  const broken: string[] = [];
  let links = 0;
  for (const file of markdown) {
    const shown = path.relative(root, file).split(path.sep).join('/');
    prose(file).forEach((raw, i) => {
      const line = raw.replace(/(`+)[^`]*?\1/g, blank);
      const targets: string[] = [];
      for (const m of line.matchAll(/\]\(\s*(<[^>\n]*>|(?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g)) targets.push(m[1]);
      const ref = /^ {0,3}\[[^\]]+\]:[ \t]*(<[^>]*>|\S+)/.exec(line)?.[1];
      if (ref) targets.push(ref);
      for (const m of line.matchAll(/<(?:a|img|source)\b[^>]*?\s(?:href|src)\s*=\s*["']([^"']*)["']/gi)) targets.push(m[1]);
      for (const target of targets.map(t => t.replace(/^<|>$/g, '').trim())) {
        if (!target || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
        links++;
        const hash = target.indexOf('#');
        const local = decode((hash < 0 ? target : target.slice(0, hash)).replace(/\?.*$/, ''));
        const anchor = hash < 0 ? '' : decode(target.slice(hash + 1));
        const dest = local === '' ? file : local.startsWith('/') ? path.join(root, local) : path.resolve(path.dirname(file), local);
        const where = `${shown}:${i + 1} → ${target}`;
        const rel = path.relative(root, dest);
        if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) broken.push(`${where} (outside the repository)`);
        else if (!fs.existsSync(dest)) broken.push(`${where} (missing)`);
        else if (anchor && /\.md$/i.test(dest) && fs.statSync(dest).isFile() && !anchorsOf(dest).has(anchor.toLowerCase())) broken.push(`${where} (no such heading)`);
      }
    });
  }
  return {files: markdown.length, links, broken};
}

function lightMain(d: Deps, a: {root: string; fail: number; files?:string[]}): number {
  const r = checkMarkdownLinks(d.fs, d.path, a.root, a.files);
  console.log(`checked ${r.links} local link(s) in ${r.files} Markdown file(s)`);
  for (const b of r.broken) console.log(`broken: ${b}`);
  return r.broken.length ? a.fail : 0;
}

/** Consumer manifest pinned to the versions the snapshot's lockfile installed. */
function makeConsumer(d: Deps, a: {build: string; pkgDir: string; consumer: string}): number {
  const {fs, path} = d;
  type Manifest = {name: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string>};
  const pkg = JSON.parse(fs.readFileSync(path.join(a.build, 'package.json'), 'utf8')) as Manifest;
  const tarballs = fs.readdirSync(a.pkgDir).filter(f => f.endsWith('.tgz'));
  if (tarballs.length !== 1) { console.error(`expected one packed tarball, found ${tarballs.length}`); return 1; }
  fs.mkdirSync(a.consumer, {recursive: true});
  fs.copyFileSync(path.join(a.pkgDir, tarballs[0]), path.join(a.consumer, 'package.tgz'));
  const installed = (name: string): string | undefined => {
    let manifest: unknown;
    try { manifest = JSON.parse(fs.readFileSync(path.join(a.build, 'node_modules', name, 'package.json'), 'utf8')); } catch { return undefined; }
    return manifest && typeof manifest === 'object' && 'version' in manifest && typeof manifest.version === 'string' ? manifest.version : undefined;
  };
  const dependencies: Record<string, string> = {[pkg.name]: 'file:./package.tgz'};
  const peers = pkg.peerDependencies ?? {};
  for (const name of new Set([...Object.keys(peers), 'react', 'react-dom'])) {
    const version = installed(name) ?? peers[name];
    if (version) dependencies[name] = version;
  }
  const devDependencies: Record<string, string> = {};
  for (const name of ['typescript', '@types/react', '@types/react-dom']) {
    const version = installed(name) ?? pkg.devDependencies?.[name];
    if (version) devDependencies[name] = version;
  }
  if (!devDependencies.typescript) { console.error('snapshot does not pin typescript'); return 1; }
  const overrides: Record<string, string> = {};
  for (const name of Object.keys(pkg.dependencies ?? {})) {
    const version = installed(name);
    if (version) overrides[name] = version;
  }
  const manifest = {name: 'harness-consumer', private: true, type: 'module', dependencies, devDependencies, overrides};
  fs.writeFileSync(path.join(a.consumer, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify(manifest));
  return 0;
}

/** Installed-tarball checks: every export target present, JS imports resolve and load, CSS imports resolve, types type-check. */
async function verifyPackage(d: Deps, a: {consumer: string; fail: number}): Promise<number> {
  const {fs, path} = d;
  const failures: string[] = [], notes: string[] = [];
  const message = (e: unknown) => e instanceof Error ? e.message : String(e);
  const consumerPkg = JSON.parse(fs.readFileSync(path.join(a.consumer, 'package.json'), 'utf8')) as {dependencies: Record<string, string>};
  const name = Object.keys(consumerPkg.dependencies).find(n => consumerPkg.dependencies[n] === 'file:./package.tgz');
  if (!name) throw new Error('consumer manifest lacks the packed package');
  const root = fs.realpathSync(path.join(a.consumer, 'node_modules', name));
  type Manifest = {exports?: unknown; files?: string[]; main?: string; module?: string; types?: string; typings?: string};
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Manifest;
  const files: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
      if (e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r); else files.push(r);
    }
  };
  walk(root, '');
  const present = new Set(files);
  const norm = (t: string) => t.replace(/^\.\//, '');
  for (const field of ['main', 'module', 'types', 'typings'] as const) {
    const t = pkg[field];
    if (typeof t === 'string' && !present.has(norm(t))) failures.push(`package.json ${field} → ${t} is not in the tarball`);
  }
  for (const entry of pkg.files ?? []) {
    if (!/[*?{}[\]!]/.test(entry) && !fs.existsSync(path.join(root, entry))) failures.push(`files entry ${entry} is not in the tarball`);
  }

  const flat = (t: unknown, conds: string[]): [string, string][] => typeof t === 'string' ? [[conds.join('+') || 'default', t]]
    : Array.isArray(t) ? t.flatMap(x => flat(x, conds))
    : t && typeof t === 'object' ? Object.entries(t).flatMap(([k, v]) => flat(v, [...conds, k])) : [];
  const raw = pkg.exports;
  const sugar = typeof raw === 'string' || Array.isArray(raw) || (!!raw && typeof raw === 'object' && !Object.keys(raw).some(k => k.startsWith('.')));
  const map = (sugar ? {'.': raw} : raw) as Record<string, unknown> | undefined;
  if (!map) failures.push('package.json has no exports map');
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const entries: {spec: string; targets: [string, string][]}[] = [];
  for (const [key, value] of Object.entries(map ?? {})) {
    const targets = flat(value, []);
    if (!targets.length) continue;
    if (!key.includes('*')) { entries.push({spec: key === '.' ? name : name + key.slice(1), targets}); continue; }
    const primary = (targets.find(([c]) => !c.split('+').includes('types')) ?? targets[0])[1];
    const parts = norm(primary).split('*');
    const re = new RegExp(`^${esc(parts[0])}${parts.slice(1).map((p, i) => (i ? '\\1' : '(.+)') + esc(p)).join('')}$`);
    const stems = [...new Set(files.flatMap(f => re.exec(f)?.[1] ?? []))];
    if (!stems.length) failures.push(`exports ${key} → ${primary} matches no files`);
    for (const stem of stems) entries.push({spec: name + key.slice(1).replaceAll('*', stem), targets: targets.map(([c, t]) => [c, t.replaceAll('*', stem)])});
  }

  const checkCss = (spec: string, file: string) => {
    const css = fs.readFileSync(file, 'utf8');
    if (!css.includes('{')) failures.push(`${spec} contains no CSS rules`);
    for (const m of css.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g)) {
      const ref = m[1];
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref)) continue;
      try {
        if (ref.startsWith('.')) fs.statSync(path.resolve(path.dirname(file), ref)); else d.resolve(ref, a.consumer);
      } catch { failures.push(`${spec}: @import "${ref}" does not resolve from a consumer`); }
    }
    for (const m of css.matchAll(/url\(\s*["']?([^"')]+?)["']?\s*\)/g)) {
      const ref = m[1].trim();
      if (/@import\s*$/.test(css.slice(Math.max(0, (m.index ?? 0) - 12), m.index)) || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) continue;
      if (!fs.existsSync(path.resolve(path.dirname(file), ref.replace(/[?#].*$/, '')))) failures.push(`${spec}: url(${ref}) is missing`);
    }
  };

  const typed: string[] = [], styles: string[] = [];
  let main: Record<string, unknown> | undefined;
  for (const {spec, targets} of entries) {
    let runtime = false, types = false;
    for (const [cond, target] of targets) {
      if (!present.has(norm(target))) { failures.push(`${spec} [${cond}] → ${target} is missing`); continue; }
      const file = path.join(root, target);
      if (cond.split('+').includes('types')) {
        types = true;
        if (!/\.d\.[cm]?ts$/.test(target)) failures.push(`${spec} [${cond}] → ${target} is not a declaration file`);
      } else if (target.endsWith('.css')) {
        if (!styles.includes(spec)) { styles.push(spec); checkCss(spec, file); }
      } else if (/\.[cm]?js$/.test(target)) runtime = true;
    }
    if (types) typed.push(spec);
    if (!runtime) continue;
    if (!types) failures.push(`${spec} has no types condition`);
    try {
      const resolved = fs.realpathSync(d.resolve(spec, a.consumer));
      if (!targets.some(([, t]) => path.join(root, t) === resolved)) failures.push(`${spec} resolves to unexpected ${path.relative(root, resolved)}`);
      const mod = await d.load(resolved);
      if (!Object.keys(mod).length) failures.push(`${spec} has no exports`);
      if (spec === name) main = mod;
    } catch (e) { failures.push(`${spec} failed to import: ${message(e)}`); }
  }
  notes.push(`checked ${entries.length} export entr${entries.length === 1 ? 'y' : 'ies'} (${typed.length} typed, ${styles.length} CSS)`);

  if (main && 'Button' in main) {
    try {
      const react = await d.load(d.resolve('react', a.consumer)) as {createElement(type: unknown, props: null, child: string): unknown};
      const server = await d.load(d.resolve('react-dom/server', a.consumer)) as {renderToString(node: unknown): string};
      if (server.renderToString(react.createElement(main.Button, null, 'harness-smoke')).includes('harness-smoke')) notes.push('Button rendered through react-dom/server');
      else failures.push('Button did not render its children');
    } catch (e) { failures.push(`Button failed to render: ${message(e)}`); }
  }

  fs.writeFileSync(path.join(a.consumer, 'css.d.ts'), 'declare module "*.css";\n');
  fs.writeFileSync(path.join(a.consumer, 'check.ts'), [
    ...styles.map(s => `import ${JSON.stringify(s)};`),
    ...typed.map((s, i) => `import * as m${i} from ${JSON.stringify(s)};`),
    `export const modules = [${typed.map((_, i) => `m${i}`).join(', ')}];`,
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(a.consumer, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', jsx: 'react-jsx', noEmit: true, skipLibCheck: true, types: []},
    files: ['check.ts', 'css.d.ts'],
  }));
  for (const n of notes) console.log(n);
  for (const f of failures) console.log(`failure: ${f}`);
  return failures.length ? a.fail : 0;
}
