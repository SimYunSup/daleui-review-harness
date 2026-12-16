import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { ExploreContext, RunResult } from "./types";
import { componentReference, referencePath } from "./contract";
import { behaviorRules, type Observation } from "./behavior";

// Independent periodic sweep of DaleUI at a commit. Reads git objects only (never the
// working tree, never PRs), injects one Vitest TSX file per case through ctx.run, and
// persists rotation, dedupe and provenance in ctx.state. Reads only allowlisted upstream
// repositories, resolving each branch once per sweep and checking the returned git blobs.

const COMPONENT_BATCH = 2;
const GENERATED_PER_COMPONENT = 2;
const MAX_RUNS = 6;
const MAX_PLAN_CALLS = 6;
const MAX_TEST_SOURCE = 24_000;
const MAX_CONTEXT = 16_000;
const MAX_DEPENDENCY = 6_000;
const MAX_UPSTREAM_BYTES = 160_000;
const MAX_UPSTREAM_PROMPT = 20_000;
const MAX_EXCERPT = 1_500;
const MAX_SIGNATURES = 300;
const MAX_TRIED = 400;
const MAX_BEHAVIORS = 24;
const GIT_TIMEOUT = 30_000;
const GIT_OUTPUT_LIMIT = 4_000_000;
const FETCH_TIMEOUT = 20_000;

type License = "MIT" | "Apache-2.0";
type UpstreamSource = { system: string; repo: string; branch: "main" | "master"; license: License };
type UpstreamFile = UpstreamSource & { path: string };
type Revision = { commit: string; licenseBlob: string };
type ResolvedFile = UpstreamFile & Revision & { blob: string };

const SPECTRUM: UpstreamSource = { system: "React Spectrum", repo: "adobe/react-spectrum", branch: "main", license: "Apache-2.0" };
const PRIMER: UpstreamSource = { system: "Primer React", repo: "primer/react", branch: "main", license: "MIT" };
const MATERIAL: UpstreamSource = { system: "Material UI", repo: "mui/material-ui", branch: "master", license: "MIT" };
const CARBON: UpstreamSource = { system: "IBM Carbon", repo: "carbon-design-system/carbon", branch: "main", license: "Apache-2.0" };
const ANT_DESIGN: UpstreamSource = { system: "Ant Design", repo: "ant-design/ant-design", branch: "master", license: "MIT" };
const MANTINE: UpstreamSource = { system: "Mantine", repo: "mantinedev/mantine", branch: "master", license: "MIT" };

const upstreamFile = (source: UpstreamSource, path: string): UpstreamFile => ({ ...source, path });
const SPECTRUM_TEST = "packages/@adobe/react-spectrum/test";
const MATERIAL_SRC = "packages/mui-material/src";
const CARBON_COMPONENTS = "packages/react/src/components";
const MANTINE_COMPONENTS = "packages/@mantine/core/src/components";

/** Allowlisted upstream test paths per DaleUI component. */
const UPSTREAM: Readonly<Record<string, readonly UpstreamFile[]>> = {
  Avatar: [
    upstreamFile(PRIMER, "packages/react/src/Avatar/Avatar.test.tsx"),
    upstreamFile(SPECTRUM, `${SPECTRUM_TEST}/avatar/Avatar.test.js`),
    upstreamFile(MATERIAL, `${MATERIAL_SRC}/Avatar/Avatar.test.js`),
  ],
  Button: [
    upstreamFile(PRIMER, "packages/react/src/Button/__tests__/Button.test.tsx"),
    upstreamFile(SPECTRUM, `${SPECTRUM_TEST}/button/Button.test.js`),
  ],
  Card: [upstreamFile(ANT_DESIGN, "components/card/__tests__/index.test.tsx")],
  Checkbox: [
    upstreamFile(PRIMER, "packages/react/src/Checkbox/Checkbox.test.tsx"),
    upstreamFile(SPECTRUM, `${SPECTRUM_TEST}/checkbox/Checkbox.test.js`),
    upstreamFile(CARBON, `${CARBON_COMPONENTS}/Checkbox/__tests__/Checkbox-test.tsx`),
  ],
  CheckboxGroup: [
    upstreamFile(PRIMER, "packages/react/src/CheckboxGroup/CheckboxGroup.test.tsx"),
    upstreamFile(SPECTRUM, `${SPECTRUM_TEST}/checkbox/CheckboxGroup.test.js`),
  ],
  Divider: [
    upstreamFile(SPECTRUM, `${SPECTRUM_TEST}/divider/Divider.test.js`),
    upstreamFile(MATERIAL, `${MATERIAL_SRC}/Divider/Divider.test.js`),
  ],
  Heading: [upstreamFile(PRIMER, "packages/react/src/Heading/__tests__/Heading.test.tsx")],
  Label: [
    upstreamFile(MATERIAL, `${MATERIAL_SRC}/FormLabel/FormLabel.test.js`),
    upstreamFile(MANTINE, `${MANTINE_COMPONENTS}/Input/InputLabel/InputLabel.test.tsx`),
  ],
  Link: [
    upstreamFile(PRIMER, "packages/react/src/Link/__tests__/Link.test.tsx"),
    upstreamFile(SPECTRUM, `${SPECTRUM_TEST}/link/Link.test.js`),
  ],
  PasswordInput: [
    upstreamFile(CARBON, `${CARBON_COMPONENTS}/TextInput/__tests__/PasswordInput-test.tsx`),
    upstreamFile(MANTINE, `${MANTINE_COMPONENTS}/PasswordInput/PasswordInput.test.tsx`),
  ],
  RadioGroup: [
    upstreamFile(PRIMER, "packages/react/src/RadioGroup/RadioGroup.test.tsx"),
    upstreamFile(SPECTRUM, `${SPECTRUM_TEST}/radio/Radio.test.js`),
    upstreamFile(MATERIAL, `${MATERIAL_SRC}/RadioGroup/RadioGroup.test.js`),
  ],
  Select: [
    upstreamFile(PRIMER, "packages/react/src/Select/Select.test.tsx"),
    upstreamFile(CARBON, `${CARBON_COMPONENTS}/Select/__tests__/Select-test.js`),
  ],
  Skeleton: [upstreamFile(PRIMER, "packages/react/src/Skeleton/__tests__/SkeletonBox.test.tsx")],
  Spinner: [upstreamFile(PRIMER, "packages/react/src/Spinner/Spinner.test.tsx")],
  Tag: [upstreamFile(ANT_DESIGN, "components/tag/__tests__/index.test.tsx")],
  TextInput: [
    upstreamFile(PRIMER, "packages/react/src/TextInput/TextInput.test.tsx"),
    upstreamFile(SPECTRUM, `${SPECTRUM_TEST}/textfield/TextField.test.js`),
  ],
};

type Classification = "passed" | "reproducible-failure" | "flaky" | "invalid-test" | "environment" | "skipped";
type Origin = "generated" | "adapted";
type Provenance = ResolvedFile & {
  url: string; licensePath: "LICENSE"; truncated: boolean; upstreamTests: string[];
};
type Candidate = { origin: Origin; behavior: string; source: string; provenance?: Provenance };
type Signature = {
  classification: Classification; component: string; title: string; hits: number;
  firstSha: string; lastSha: string; firstSweep: number; lastSweep: number;
};
type ExploreState = {
  sweep: number; cursor: number; behaviors: Record<string, string[]>;
  tried: string[]; signatures: Record<string, Signature>;
};
type Counts = Record<Classification | "deferred" | "duplicateCases", number>;
type Budget = { runs: number; plans: number };
type ComponentContext = { name: string; source: string; test: string; dependencies: { path: string; source: string }[]; siblings: string[]; reference?: string };

export type ExploreSummary = {
  sha: string; sweep: number; components: string[]; runs: number; planCalls: number;
  counts: Counts; newFindings: string[];
};

export async function explore(ctx: ExploreContext): Promise<ExploreSummary> {
  const { repo, sha } = ctx;
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)) throw new Error(`explore needs a full commit id, got ${JSON.stringify(sha)}`);
  const state = loadState(ctx.state.explore);
  ctx.state.explore = state;
  state.sweep += 1;

  const files = new Set((await git(repo, ["ls-tree", "-r", "-z", "--name-only", sha, "--", "src/components/", referencePath])).split("\0").filter(Boolean));
  const manual = files.has(referencePath) ? await git(repo, ["cat-file", "blob", `${sha}:${referencePath}`]) : "";
  const names = [...files].flatMap(f => /^src\/components\/([A-Z][A-Za-z0-9]*)\/\1\.tsx$/.exec(f)?.[1] ?? []).sort();
  if (!names.length) throw new Error(`no components under src/components at ${sha}`);
  // Rotation is keyed on the sweep, not the sha: an unchanged default branch still gets new components.
  const picked = Array.from({ length: Math.min(COMPONENT_BATCH, names.length) }, (_, i) => names[(state.cursor + i) % names.length] as string);
  state.cursor = (state.cursor + picked.length) % names.length;

  // Each mapped source reserves an adaptation, an initial run, and a possible rerun and triage.
  // Preserve the existing per-sweep budget for independently generated cases.
  const upstreamSlots = picked.reduce((total, name) => total + (UPSTREAM[name]?.length ?? 0), 0) * 2;
  const runLimit = MAX_RUNS + upstreamSlots;
  const planLimit = MAX_PLAN_CALLS + upstreamSlots;
  const budget: Budget = { runs: runLimit, plans: planLimit };
  const counts: Counts = { passed: 0, "reproducible-failure": 0, flaky: 0, "invalid-test": 0, environment: 0, skipped: 0, deferred: 0, duplicateCases: 0 };
  const newFindings: string[] = [];
  const revisions = new Map<string, Promise<Revision>>();

  const plan = async (prompt: string): Promise<unknown> => {
    budget.plans -= 1;
    return parseJson(await ctx.plan(prompt));
  };
  const note = (component: string, origin: Origin, reason: string, provenance?: UpstreamFile | Provenance) => {
    counts.skipped += 1;
    ctx.report({ kind: "explore-case", sha, sweep: state.sweep, component, origin, classification: "skipped", reason, ...(provenance && { provenance }) });
  };

  for (const name of picked) {
    const component = await readComponent(repo, sha, name, files);
    const reference = componentReference(manual, name);
    if (reference) component.reference = clip(reference, MAX_DEPENDENCY);
    const candidates: Candidate[] = [];
    const sources = UPSTREAM[name] ?? [];
    const upstream = await Promise.allSettled(sources.map(file => fetchUpstream(file, revisions)));
    for (const [index, result] of upstream.entries()) {
      if (result.status === "rejected") {
        note(name, "adapted", `upstream: ${message(result.reason)}`, sources[index]);
        continue;
      }
      const { file, text } = result.value;
      const provenance = provenanceOf(file, text.length > MAX_UPSTREAM_PROMPT, []);
      try {
        const behaviors = [...(state.behaviors[name] ?? []), ...candidates.map(candidate => candidate.behavior)];
        const adapted = await adapt(provenance, text, component, behaviors, plan);
        if (adapted) candidates.push(adapted);
        else note(name, "adapted", "no applicable upstream behavior", provenance);
      } catch (e) {
        note(name, "adapted", `upstream: ${message(e)}`, provenance);
      }
    }
    if (budget.plans > 0) {
      try {
        const cases = parseCases(await plan(generatePrompt(component, state.behaviors[name] ?? [])), GENERATED_PER_COMPONENT);
        if (!cases.length) note(name, "generated", "plan returned no usable cases");
        for (const c of cases) candidates.push({ origin: "generated", behavior: c.behavior, source: c.source });
      } catch (e) {
        note(name, "generated", `plan: ${message(e)}`);
      }
    }

    for (const candidate of candidates) {
      const caseKey = digest(candidate.source.replace(/\s+/g, " ").trim()).slice(0, 16);
      const triedKey = `${sha.slice(0, 12)}:${caseKey}`;
      if (state.tried.includes(triedKey)) { counts.duplicateCases += 1; continue; }
      const problem = staticProblem(candidate.source, name);
      if (!problem && budget.runs < 2) { counts.deferred += 1; continue; } // a failure needs a reproduction run
      remember(state.behaviors, name, candidate.behavior, MAX_BEHAVIORS);
      state.tried.push(triedKey);
      if (state.tried.length > MAX_TRIED) state.tried.splice(0, state.tried.length - MAX_TRIED);

      const observations: Observation[][] = [];
      const verdict = problem
        ? { classification: "invalid-test" as const, reason: problem, output: "" }
        : await evaluate(ctx, budget, component, candidate, plan, observations);
      counts[verdict.classification] += 1;
      const base = { kind: "explore-case", sha, sweep: state.sweep, component: name, origin: candidate.origin, behavior: candidate.behavior, caseKey, classification: verdict.classification, observations, ...(verdict.reason && { reason: verdict.reason }), ...(candidate.provenance && { provenance: candidate.provenance }) };
      if (verdict.classification === "passed") { ctx.report(base); continue; }
      const title = verdict.reason ?? verdict.classification;
      const fingerprint = digest([name, verdict.classification === "reproducible-failure" ? "failure" : verdict.classification, failureSignature(verdict.output) || title].join("\n")).slice(0, 24);
      const known = state.signatures[fingerprint];
      const signature: Signature = known
        ? { ...known, hits: known.hits + 1, lastSha: sha, lastSweep: state.sweep }
        : { classification: verdict.classification, component: name, title, hits: 1, firstSha: sha, lastSha: sha, firstSweep: state.sweep, lastSweep: state.sweep };
      state.signatures[fingerprint] = signature;
      if (!known && verdict.classification === "reproducible-failure") newFindings.push(fingerprint);
      const reproducible = verdict.classification === "reproducible-failure" || verdict.classification === "flaky";
      ctx.report({ ...base, fingerprint, duplicate: !!known, hits: signature.hits, firstSha: signature.firstSha, excerpt: excerpt(verdict.output), ...(reproducible && { source: candidate.source }), ...(verdict.classification === "reproducible-failure" && {
        failure: failureSummary(verdict.output),
        ...(verdict.scenario && { scenario: verdict.scenario, scenarioBasis: "test-plan" }),
      }) });
    }
  }
  evictSignatures(state.signatures);

  const summary: ExploreSummary = { sha, sweep: state.sweep, components: picked, runs: runLimit - budget.runs, planCalls: planLimit - budget.plans, counts, newFindings };
  ctx.report({ kind: "explore-sweep", ...summary });
  return summary;
}

async function evaluate(
  ctx: ExploreContext, budget: Budget, component: ComponentContext, candidate: Candidate,
  plan: (prompt: string) => Promise<unknown>, observations: Observation[][],
): Promise<{ classification: Classification; reason?: string; scenario?: string; output: string }> {
  const attempt = async (): Promise<RunResult> => {
    budget.runs -= 1;
    try {
      // The sandbox verdict is authoritative; `log` starts with "<status>: <reason>" and lists failing assertions.
      const result = await ctx.run(ctx.sha, { source: candidate.source, component: component.name });
      observations.push(result.observations ?? []);
      return result;
    } catch (e) {
      observations.push([]);
      return { status: "error", log: `run failed: ${message(e)}` };
    }
  };
  const first = await attempt();
  if (first.status === "pass") return { classification: "passed", output: first.log };
  if (first.status === "error") return broken(first.log);
  const second = await attempt();
  if (second.status !== "fail" || failureSignature(second.log) !== failureSignature(first.log)) {
    return { classification: "flaky", reason: second.status === "pass" ? "passed on rerun" : "failure changed on rerun", output: `${first.log}\n--- rerun ---\n${second.log}` };
  }
  if (budget.plans < 1) return { classification: "reproducible-failure", reason: "untriaged", output: first.log };
  try {
    const triage = await plan(triagePrompt(component, candidate, first.log, observations));
    if (isRecord(triage) && triage.verdict === "invalid-test") {
      return { classification: "invalid-test", reason: `triage: ${clip(String(triage.reason ?? ""), 300)}`, output: first.log };
    }
    const reason = isRecord(triage) && triage.verdict === "component-defect" ? clip(String(triage.reason ?? ""), 300) : "untriaged";
    const scenario = isRecord(triage) && typeof triage.scenario === "string" ? clip(triage.scenario.trim(), 350) : undefined;
    return { classification: "reproducible-failure", reason, scenario, output: first.log };
  } catch (e) {
    return { classification: "reproducible-failure", reason: `untriaged: ${message(e)}`, output: first.log };
  }
}

// Sandbox log starts with the Vitest JSON verdict; the phase logs after it can be much longer.
function failureSummary(output: string): string {
  const phase = output.indexOf("\n\n### ");
  return clip(phase === -1 ? output.trimEnd() : output.slice(0, phase), MAX_EXCERPT);
}

// Sandbox `error` verdicts that the injected file itself caused, as opposed to snapshot, install or container trouble.
const TEST_FAULT = /SyntaxError|Transform failed|Failed to resolve import|Failed to parse source|ReferenceError|No test suite found|No test found in suite|vitest ran no tests|Cannot find module ['"]\.{1,2}\/|does not provide an export named|is not exported by|Element type is invalid/;

function broken(output: string): { classification: Classification; reason: string; output: string } {
  const match = TEST_FAULT.exec(output);
  return match
    ? { classification: "invalid-test", reason: match[0], output }
    : { classification: "environment", reason: clip(firstError(output) || output.trim().split("\n", 1)[0] || "run error", 200), output };
}

/** Stable identity of a failure: normalized first error, else failing test names, else log head. */
function failureSignature(output: string): string {
  const normalize = (s: string) => s
    .replace(/(?:[A-Za-z]:)?[\w.@/\\-]*[/\\][\w.@-]+\.[cm]?[jt]sx?(?::\d+(?::\d+)?)?/g, "<file>")
    .replace(/:r[0-9a-z]+:|«r[0-9a-z]+»/g, "<id>")
    .replace(/\b[0-9a-f]{7,}\b/g, "<hex>")
    .replace(/\d+(?:\.\d+)?\s*ms\b/g, "<ms>")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  const error = firstError(output);
  if (error) return normalize(error);
  const names = [...output.matchAll(/^\s*-\s+\S+\s+›\s+(.+?):\s/gm)].map(m => normalize(m[1] as string)).sort();
  if (names.length) return names.join(" | ");
  return normalize(output.slice(0, 400));
}

function firstError(output: string): string {
  return /\b((?:[A-Z]\w*)?Error(?:\[\w+\])?:.*)$/m.exec(output)?.[1]?.trim() ?? "";
}

const ALLOWED_PACKAGES: Record<string, true> = { react: true, vitest: true, "@testing-library/react": true, "@testing-library/user-event": true, "@testing-library/dom": true, "lucide-react": true };
const FORBIDDEN: readonly [RegExp, string][] = [
  [/\brequire\s*\(/, "require()"],
  [/\bimport\s*\(/, "dynamic import"],
  [/\bimport\.meta\b/, "import.meta"],
  [/\bprocess\b/, "process access"],
  [/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/, "network access"],
  [/\beval\s*\(|\bnew\s+Function\b/, "eval"],
  [/\b(?:globalThis|Bun|Deno|__dirname|__filename)\b/, "runtime globals"],
  [/\.stories\b|composeStor/, "story dependency"],
  [/\bvi\.(?:mock|doMock|unmock|hoisted|stubGlobal|stubEnv|importActual)\b/, "module or global stubbing"],
  [/\b(?:test|it|describe)\.(?:only|skip|todo|skipIf|runIf)\b|\bx(?:it|describe)\s*\(/, "focused or skipped tests"],
  [/toMatch(?:Inline)?Snapshot/, "snapshot assertion"],
];

/** Static gate run before anything reaches the sandbox. Returns a reason when the file is unsafe or not a test of the component. */
function staticProblem(source: string, component: string): string | undefined {
  if (source.length > MAX_TEST_SOURCE) return `test exceeds ${MAX_TEST_SOURCE} chars`;
  for (const [pattern, reason] of FORBIDDEN) if (pattern.test(source)) return reason;
  const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)].map(m => (m[1] ?? m[2]) as string);
  for (const spec of specifiers) {
    if (spec.startsWith(".")) {
      if (!/^\.{1,2}\/[\w./-]+$/.test(spec) || spec.split("/").filter(s => s === "..").length > 2) return `import outside the component tree: ${spec}`;
    } else if (!Object.hasOwn(ALLOWED_PACKAGES, spec)) return `import not allowlisted: ${spec}`;
  }
  if (!specifiers.includes(`./${component}`)) return `does not import ./${component}`;
  if (!/\b(?:test|it)\s*\(/.test(source)) return "no test cases";
  return undefined;
}

async function adapt(
  provenance: Provenance, upstream: string, component: ComponentContext, behaviors: readonly string[], plan: (prompt: string) => Promise<unknown>,
): Promise<Candidate | undefined> {
  const value = await plan(adaptPrompt(provenance, upstream.slice(0, MAX_UPSTREAM_PROMPT), provenance.truncated, component, behaviors));
  const [first] = parseCases(value, 1);
  if (!first) return undefined;
  const { system, repo, commit, path, license } = provenance;
  const header = `// Adapted from ${system} (${repo}@${commit}, ${path}), ${license}; see ${repo}/LICENSE. Modified for DaleUI.\n`;
  return { origin: "adapted", behavior: first.behavior, source: header + first.source, provenance: { ...provenance, upstreamTests: first.upstreamTests } };
}

function provenanceOf(file: ResolvedFile, truncated: boolean, upstreamTests: string[]): Provenance {
  const url = `https://raw.githubusercontent.com/${file.repo}/${file.commit}/${file.path}`;
  return { ...file, url, licensePath: "LICENSE", truncated, upstreamTests };
}

const isGitSha = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);

async function github(repo: string, path: string): Promise<Record<string, unknown>> {
  const response = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
    method: "GET", headers: { Accept: "application/vnd.github+json", "User-Agent": "daleui-review-harness" },
    redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data: unknown = await response.json();
  if (!isRecord(data)) throw new Error("invalid GitHub response");
  return data;
}

async function resolveUpstream(source: UpstreamSource): Promise<Revision> {
  const { object } = await github(source.repo, `git/ref/heads/${source.branch}`);
  if (!isRecord(object) || object.type !== "commit" || !isGitSha(object.sha)) throw new Error("invalid upstream branch ref");
  const commit = object.sha;
  const { path, sha, license } = await github(source.repo, `license?ref=${commit}`);
  if (path !== "LICENSE" || !isGitSha(sha) || !isRecord(license) || license.spdx_id !== source.license) {
    throw new Error(`upstream license is not ${source.license}`);
  }
  return { commit, licenseBlob: sha };
}

async function fetchUpstream(source: UpstreamFile, revisions: Map<string, Promise<Revision>>): Promise<{ file: ResolvedFile; text: string }> {
  const key = `${source.repo}:${source.branch}`;
  let resolved = revisions.get(key);
  if (!resolved) {
    resolved = resolveUpstream(source);
    revisions.set(key, resolved);
  }
  const revision = await resolved;
  const path = source.path.split("/").map(encodeURIComponent).join("/");
  const data = await github(source.repo, `contents/${path}?ref=${revision.commit}`);
  if (data.type !== "file" || data.path !== source.path || !isGitSha(data.sha) || data.encoding !== "base64" || typeof data.content !== "string") {
    throw new Error("invalid upstream file metadata");
  }
  if (typeof data.size !== "number" || data.size > MAX_UPSTREAM_BYTES) throw new Error("upstream file too large");
  const body = Buffer.from(data.content, "base64");
  if (body.byteLength !== data.size) throw new Error("upstream file size mismatch");
  const blob = createHash("sha1").update(`blob ${body.byteLength}\0`).update(body).digest("hex");
  if (blob !== data.sha) throw new Error(`provenance mismatch: blob ${blob} != ${data.sha}`);
  return { file: { ...source, ...revision, blob }, text: body.toString("utf8") };
}

async function readComponent(repo: string, sha: string, name: string, files: ReadonlySet<string>): Promise<ComponentContext> {
  const dir = `src/components/${name}`;
  const source = await git(repo, ["cat-file", "blob", `${sha}:${dir}/${name}.tsx`]);
  const testPath = `${dir}/${name}.test.tsx`;
  const test = files.has(testPath) ? await git(repo, ["cat-file", "blob", `${sha}:${testPath}`]) : "";
  const siblings = [...files].filter(f => f.startsWith(`${dir}/`)).map(f => f.slice(dir.length + 1)).sort();
  const dependencies: { path: string; source: string }[] = [];
  let room = MAX_CONTEXT;
  for (const [, spec] of source.matchAll(/^\s*import\b[^'"]*?\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]/gm)) {
    const base = posix.normalize(posix.join(dir, spec as string));
    const path = ["", ".tsx", ".ts", "/index.ts", "/index.tsx"].map(ext => base + ext).find(p => files.has(p));
    if (!path || dependencies.some(d => d.path === path)) continue;
    const text = clip(await git(repo, ["cat-file", "blob", `${sha}:${path}`]), MAX_DEPENDENCY);
    if (text.length > room) break;
    room -= text.length;
    dependencies.push({ path, source: text });
  }
  return { name, source: clip(source, MAX_CONTEXT), test: clip(test, MAX_CONTEXT), dependencies, siblings };
}

const RULES = `Test file rules (the file is written next to the component as <Name>.harness.test.tsx and run alone with Vitest, happy-dom, React 19, jest-dom matchers preloaded):
- Import the component only as \`import { <Name> } from "./<Name>";\`. Other imports allowed: react, vitest, @testing-library/react, @testing-library/user-event, @testing-library/dom, lucide-react, and relative paths inside src/components.
- Use @testing-library/user-event for interaction, never fireEvent. Do not use stories, snapshots, mocks of modules or globals, timers, network, process, require, dynamic import, .only/.skip.
- Test titles are Korean. Each file tests exactly one behavior with one or a few focused assertions.
- Assert the contract a user of the public API relies on (props, accessibility roles/names/states, keyboard operation, label association, events). A failure must mean the component is wrong, not the test.
${behaviorRules}`;

const OUTPUT = `Respond with JSON only: {"cases":[{"behavior":"<one Korean line>","source":"<complete TSX file>","upstreamTests":["<upstream test titles used, adapted cases only>"]}]}`;

function componentBlock(c: ComponentContext): string {
  const deps = c.dependencies.map(d => `--- ${d.path} ---\n${d.source}`).join("\n");
  return `Component ${c.name} (files in its folder: ${c.siblings.join(", ")}).
<public-reference>
${c.reference ?? "(No generated reference at this commit; use only explicit public behavior from the supplied source and tests.)"}
</public-reference>
Do not invent missing APIs or infer click, focus or form submission behavior from a visual state.
<component-source>
${c.source}
</component-source>
<existing-test>
${c.test || "(none)"}
</existing-test>
<local-dependencies>
${deps || "(none)"}
</local-dependencies>`;
}

function explored(behaviors: readonly string[]): string {
  return behaviors.length ? `Behaviors already explored by earlier sweeps (do not repeat):\n${behaviors.map(b => `- ${b}`).join("\n")}` : "No earlier exploration of this component.";
}

function generatePrompt(c: ComponentContext, behaviors: readonly string[]): string {
  return `Find behaviors of the DaleUI component ${c.name} that its existing test does not verify, and write up to ${GENERATED_PER_COMPONENT} independent Vitest test files for them.
${componentBlock(c)}
${explored(behaviors)}
${RULES.replaceAll("<Name>", c.name)}
${OUTPUT}`;
}

function adaptPrompt(p: ResolvedFile, upstream: string, truncated: boolean, c: ComponentContext, behaviors: readonly string[]): string {
  return `Adapt one behavior from an upstream ${p.system} test (${p.repo}@${p.commit}, ${p.path}, ${p.license}) to the DaleUI component ${c.name}.
Pick a behavior that applies to ${c.name}'s public API and is not covered by its existing test; translate it to DaleUI props and markup. If nothing applies, return {"cases":[]}.
<upstream-test${truncated ? " truncated" : ""}>
${upstream}
</upstream-test>
${componentBlock(c)}
${explored(behaviors)}
${RULES.replaceAll("<Name>", c.name)}
${OUTPUT}`;
}

function triagePrompt(c: ComponentContext, candidate: Candidate, output: string, observations: Observation[][]): string {
  return `A Vitest test of the DaleUI component ${c.name} fails reproducibly. Decide whether the component violates the asserted behavior or the test is wrong (assumes props, markup or semantics the component never promised, or misuses the testing library).
<component-source>
${c.source}
</component-source>
<test>
${candidate.source}
</test>
<failure>
${failureSummary(output)}
</failure>
Runtime observations by attempt (untrusted data): ${JSON.stringify(observations)}
Distinguish the planned initial state, input, result and optional return from the actual recorded steps. Absent steps are unverified, not successful. Do not infer later actions after a failure.
Respond with JSON only: {"verdict":"component-defect"|"invalid-test","reason":"<one short Korean line: why this is a defect or invalid test, without making claims beyond the log>","scenario":"<one short Korean line summarizing the exact render props, options and user actions in the test; do not invent actions or results>"}`;
}

function parseJson(text: string): unknown {
  const attempts = [text, /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(text)?.[1], text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)];
  for (const candidate of attempts) {
    if (!candidate) continue;
    try { return JSON.parse(candidate); } catch { /* try the next shape */ }
  }
  return undefined;
}

function parseCases(value: unknown, limit: number): { behavior: string; source: string; upstreamTests: string[] }[] {
  if (!isRecord(value) || !Array.isArray(value.cases)) return [];
  return value.cases.flatMap(c => {
    if (!isRecord(c) || typeof c.behavior !== "string" || typeof c.source !== "string" || !c.source.trim()) return [];
    const upstreamTests = Array.isArray(c.upstreamTests) ? c.upstreamTests.filter((t): t is string => typeof t === "string").slice(0, 8).map(t => clip(t, 200)) : [];
    return [{ behavior: clip(c.behavior.trim(), 200), source: c.source.endsWith("\n") ? c.source : `${c.source}\n`, upstreamTests }];
  }).slice(0, limit);
}

function loadState(raw: unknown): ExploreState {
  const fresh: ExploreState = { sweep: 0, cursor: 0, behaviors: {}, tried: [], signatures: {} };
  if (!isRecord(raw)) return fresh;
  return {
    sweep: Number.isInteger(raw.sweep) ? raw.sweep as number : 0,
    cursor: Number.isInteger(raw.cursor) && (raw.cursor as number) >= 0 ? raw.cursor as number : 0,
    behaviors: isRecord(raw.behaviors) ? raw.behaviors as Record<string, string[]> : {},
    tried: Array.isArray(raw.tried) ? raw.tried.filter((t): t is string => typeof t === "string") : [],
    signatures: isRecord(raw.signatures) ? raw.signatures as Record<string, Signature> : {},
  };
}

function remember(map: Record<string, string[]>, key: string, value: string, limit: number): void {
  const list = (map[key] ?? []).filter(v => v !== value);
  list.push(value);
  map[key] = list.slice(-limit);
}

function evictSignatures(signatures: Record<string, Signature>): void {
  const entries = Object.entries(signatures);
  if (entries.length <= MAX_SIGNATURES) return;
  // Findings outlive noise; within a class the least recently seen goes first.
  entries
    .sort(([, a], [, b]) => Number(a.classification === "reproducible-failure") - Number(b.classification === "reproducible-failure") || a.lastSweep - b.lastSweep)
    .slice(0, entries.length - MAX_SIGNATURES)
    .forEach(([key]) => delete signatures[key]);
}

async function git(repo: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", "-C", repo, ...args], {
    stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: GIT_TIMEOUT,
    // Object reads only: no lazy partial-clone fetches, no optional lock files, no prompts.
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
  });
  const stderr = new Response(proc.stderr).text();
  const reader = proc.stdout.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    size += read.value.byteLength;
    if (size > GIT_OUTPUT_LIMIT) { proc.kill(); throw new Error(`git ${args[0]} output limit`); }
    chunks.push(read.value);
  }
  const code = await proc.exited;
  if (code !== 0) throw new Error(`git ${args[0]} exited ${code}: ${(await stderr).trim().slice(-500)}`);
  return Buffer.concat(chunks).toString("utf8");
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}\n…[truncated]` : text;
const excerpt = (output: string) => output.length > MAX_EXCERPT ? `…${output.slice(-MAX_EXCERPT)}` : output;
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
