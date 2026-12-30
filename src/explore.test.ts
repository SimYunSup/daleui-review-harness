import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { explore } from "./explore";
import { browserTargets } from "./browser-runner";
import type { ExploreContext, RunResult } from "./types";

type Report = Record<string, unknown>;
type RunCall = { sha: string; component: string; source: string };

let repo = "";
let sha = "";

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", repo, "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "core.autocrlf=false", ...args]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

function put(path: string, content: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "daleui-explore-"));
  git("init", "-q");
  put("skills/daleui/components.md", "## Button\n\n`import { Button } from \"daleui\"`\n\n## Label\n\nLABEL_MANUAL_ONLY\n");
  put("src/components/Button/Button.tsx", "export function Button() { return <button>COMMITTED_BUTTON</button>; }\n");
  put("src/components/Button/Button.test.tsx", "test(\"텍스트와 함께 버튼이 렌더링됨\", () => {});\n");
  put("src/components/Checkbox/Checkbox.tsx", "import type { FieldProps } from \"../shared/types\";\nexport function Checkbox(_: FieldProps) { return <input type=\"checkbox\" />; }\n");
  put("src/components/Button/Button.stories.tsx", "export const Basic = {};\n");
  put("src/components/Checkbox/Checkbox.stories.tsx", "export const Basic = {};\n");
  put("src/components/Label/Label.tsx", "export function Label() { return <label>LABEL</label>; }\n");
  put("src/components/shared/types.ts", "export interface FieldProps { SHARED_FIELD_PROPS?: string }\n");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  sha = git("rev-parse", "HEAD");
  // Uncommitted edits must never reach the sweep.
  put("src/components/Button/Button.tsx", "WORKTREE_ONLY\n");
  put("skills/daleui/components.md", "## Button\n\nWORKTREE_ONLY");
  put("src/components/Zeta/Zeta.tsx", "export const Zeta = () => null;\n");
  put("src/components/Zeta/Zeta.stories.tsx", "export const Basic = {};\n");
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

const fetchSpy = spyOn(globalThis, "fetch");
afterEach(() => fetchSpy.mockReset());

test("브라우저는 커밋된 스토리 중 미방문 대상을 먼저 고르고 실패한 대상에 머무르지 않는다", async () => {
  const base = join(repo, "browser");
  expect(await browserTargets(repo, sha, base, {all: true})).toEqual(["Button", "Checkbox"]);
  expect(await browserTargets(repo, sha, base)).toEqual(["Button"]);
  put("browser/Button/2026-12-01T00-00-00.000Z-auto-first/error.json", "{}");
  expect(await browserTargets(repo, sha, base)).toEqual(["Checkbox"]);
  put("browser/Checkbox/2026-12-02T00-00-00.000Z-second/report.json", "{}");
  expect(await browserTargets(repo, sha, base)).toEqual(["Button"]);
  expect(await browserTargets(repo, sha, base, {requested: "Checkbox"})).toEqual(["Checkbox"]);
  expect(await browserTargets(repo, sha, base, {since: sha})).toEqual([]);
  await expect(browserTargets(repo, sha, base, {requested: "Zeta"})).rejects.toThrow("탐색할 스토리가 없습니다");
});

const FIXTURE_COMMIT = "1".repeat(40);

function offline(
  content: Record<string, { text: string; sha?: string }> = {},
  commit = FIXTURE_COMMIT,
): void {
  fetchSpy.mockImplementation((async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname);
    const branch = /^\/repos\/(?:mui\/material-ui|ant-design\/ant-design|mantinedev\/mantine)\//.test(path) ? "master" : "main";
    if (path.endsWith(`/git/ref/heads/${branch}`)) return Response.json({ object: { type: "commit", sha: commit } });
    if (url.searchParams.get("ref") !== commit) return new Response("wrong ref", { status: 400 });
    if (path.endsWith("/license")) {
      const spdx_id = /^\/repos\/(?:adobe|carbon-design-system)\//.test(path) ? "Apache-2.0" : "MIT";
      return Response.json({ path: "LICENSE", sha: "a18858fb7b014098cba85703e66609be66a26ef5", license: { spdx_id } });
    }
    const fixture = content[path.replace(/^\/repos\/([^/]+\/[^/]+)\/contents\//, "$1/")];
    if (!fixture) return new Response("not found", { status: 404 });
    const bytes = Buffer.from(fixture.text);
    const sha = fixture.sha ?? createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    return Response.json({ type: "file", path: path.split("/contents/")[1], encoding: "base64", size: bytes.length, content: bytes.toString("base64"), sha });
  }) as typeof fetch);
}

function harness(options: {
  plan: (prompt: string) => string;
  run?: (call: RunCall, attempt: number) => RunResult;
  state?: Record<string, unknown>;
}) {
  const reports: Report[] = [];
  const prompts: string[] = [];
  const runs: RunCall[] = [];
  const state = options.state ?? {};
  const ctx: ExploreContext = {
    repo,
    sha,
    state,
    report: record => { reports.push(record); },
    plan: async prompt => { prompts.push(prompt); return options.plan(prompt); },
    run: async (rev, { source = "", component = "" }) => {
      const call = { sha: rev, component, source };
      runs.push(call);
      return options.run?.(call, runs.filter(r => r.source === source).length) ?? { status: "error", log: "error: unexpected run" };
    },
  };
  const cases = () => reports.filter(r => r.kind === "explore-case");
  return { ctx, reports, prompts, runs, state, cases };
}

const componentOf = (prompt: string) => /DaleUI component (\w+)/.exec(prompt)?.[1] ?? "";
const cases = (...items: { behavior: string; source: string; upstreamTests?: string[] }[]) => JSON.stringify({ cases: items });
const testFile = (component: string, title: string, body = "expect(true).toBe(true);") =>
  `import { render } from "@testing-library/react";\nimport { expect, test } from "vitest";\nimport { ${component} } from "./${component}";\n\ntest("${title}", () => {\n  render(<${component} />);\n  ${body}\n});\n`;
// Shapes of src/sandbox.ts verdicts: status is authoritative, `log` starts with "<status>: <reason>".
const failLog = (title: string): RunResult => ({
  status: "fail",
  log: `fail: 1 of 1 test(s) failed:\n- src/components/Button/Button.harness.test.tsx › ${title}: AssertionError: expected <button> to have attribute "aria-disabled"\n\n### vitest: exit 1 in 4.2s\n`,
});
const passLog: RunResult = { status: "pass", log: "pass: 1 passed, 0 skipped in 1 file(s)\n\n### vitest: exit 0 in 3.9s" };

test("커밋된 git 객체만 읽고 같은 sha에서도 컴포넌트를 순환한다", async () => {
  offline();
  const h = harness({ plan: () => cases() });
  const first = await explore(h.ctx);
  const second = await explore(h.ctx);
  const third = await explore(h.ctx);

  expect([first.components, second.components, third.components]).toEqual([["Button", "Checkbox"], ["Label", "Button"], ["Checkbox", "Label"]]);
  expect([first.sha, second.sha, third.sha]).toEqual([sha, sha, sha]);
  const buttonPrompt = h.prompts.find(p => componentOf(p) === "Button") ?? "";
  expect(buttonPrompt).toContain("COMMITTED_BUTTON");
  expect(buttonPrompt).toContain('import { Button } from "daleui"');
  expect(buttonPrompt).not.toContain("LABEL_MANUAL_ONLY");
  expect(buttonPrompt).toContain("텍스트와 함께 버튼이 렌더링됨");
  expect(h.prompts.join("\n")).not.toContain("WORKTREE_ONLY");
  expect(h.prompts.find(p => componentOf(p) === "Checkbox")).toContain("SHARED_FIELD_PROPS");
  expect([first, second, third].flatMap(s => s.components)).not.toContain("Zeta");
  for (const [input, init] of fetchSpy.mock.calls) {
    expect(String(input)).toMatch(/^https:\/\/api\.github\.com\/repos\/(?:primer\/react|adobe\/react-spectrum|mui\/material-ui|carbon-design-system\/carbon|mantinedev\/mantine)\//);
    expect(init?.method ?? "GET").toBe("GET");
  }
  const upstreamUrls = fetchSpy.mock.calls.map(([input]) => String(input));
  expect(upstreamUrls).toContain("https://api.github.com/repos/mui/material-ui/git/ref/heads/master");
  expect(upstreamUrls).toContain(`https://api.github.com/repos/mui/material-ui/contents/packages/mui-material/src/FormLabel/FormLabel.test.js?ref=${FIXTURE_COMMIT}`);
  expect(h.runs).toEqual([]);
});

test("재현되는 실패를 결함으로 분류하고 이후 같은 실패는 중복으로 집계한다", async () => {
  offline();
  let generation = 0;
  const h = harness({
    plan: prompt => {
      if (prompt.includes("fails reproducibly")) return JSON.stringify({ verdict: "component-defect", reason: "aria-disabled 누락", scenario: "disabled 속성으로 버튼을 렌더링한다" });
      const component = componentOf(prompt);
      generation += 1;
      return cases({ behavior: `${component} 비활성 상태 ${generation}`, source: testFile(component, `비활성 상태 ${generation}`) });
    },
    run: call => {
      if (call.component !== "Button") return passLog;
      const failure = failLog("disabled 버튼을 검사한다");
      return { ...failure, log: `${failure.log}${"DOM dump ".repeat(250)}` };
    },
  });

  const first = await explore(h.ctx);
  const firstFailure = h.cases().find(r => r.component === "Button" && r.origin === "generated");
  expect(firstFailure).toMatchObject({ classification: "reproducible-failure", duplicate: false, hits: 1, reason: "aria-disabled 누락", firstSha: sha });
  const expectedFailure = 'Button.harness.test.tsx › disabled 버튼을 검사한다: AssertionError: expected <button> to have attribute "aria-disabled"';
  expect(firstFailure?.scenario).toBe("disabled 속성으로 버튼을 렌더링한다");
  expect(firstFailure?.failure).toBe(`fail: 1 of 1 test(s) failed:\n- src/components/Button/${expectedFailure}`);
  const triage = h.prompts.find(prompt => prompt.includes("fails reproducibly"));
  expect(triage).toContain(expectedFailure);
  expect(triage).not.toContain("DOM dump");
  expect(firstFailure?.source).toContain("import { Button } from \"./Button\"");
  expect(h.cases().find(r => r.component === "Checkbox" && r.origin === "generated")).toMatchObject({ classification: "passed" });
  expect(h.runs.filter(r => r.component === "Button")).toHaveLength(2);
  expect(new Set(h.runs.map(r => r.sha))).toEqual(new Set([sha]));
  expect(first.newFindings).toEqual([firstFailure?.fingerprint as string]);
  expect(first.counts).toMatchObject({ "reproducible-failure": 1, passed: 1 });

  h.reports.length = 0;
  const second = await explore(h.ctx);
  const again = h.cases().find(r => r.component === "Button" && r.origin === "generated");
  expect(again).toMatchObject({ classification: "reproducible-failure", duplicate: true, hits: 2, fingerprint: firstFailure?.fingerprint });
  expect(again?.behavior).not.toBe(firstFailure?.behavior);
  expect(second.newFindings).toEqual([]);
  expect(h.reports.at(-1)).toMatchObject({ kind: "explore-sweep", sweep: 2, sha });
});

test("탐색은 시나리오 문구가 아니라 실행별 관찰값만 남기고 실패 이후의 복귀를 추정하지 않는다", async () => {
  offline();
  const initial = {stage:"initial" as const, label:"선택", actual:false, expected:false};
  const input = {stage:"input" as const, label:"클릭"};
  const result = {stage:"result" as const, label:"선택", actual:false, expected:true};
  const h = harness({
    plan: prompt => {
      if (prompt.includes("fails reproducibly")) return JSON.stringify({ verdict:"component-defect", reason:"선택 실패", scenario:"클릭 후 다시 클릭하여 복귀" });
      const component = componentOf(prompt);
      return cases({ behavior:"클릭 후 복귀", source:testFile(component, "클릭 후 복귀", "expect(screen.getByRole('checkbox')).toBeChecked();") });
    },
    run: (call, attempt) => call.component === "Button" ? passLog :
      {...failLog("클릭 후 복귀"), observations:attempt === 1 ? [initial, input, result] : [initial, input]},
  });
  await explore(h.ctx);
  const generated = h.cases().filter(r => r.origin === "generated");
  expect(generated[0]).toMatchObject({ classification:"passed", observations:[[]] });
  expect(generated[1]).toMatchObject({ classification:"reproducible-failure", scenarioBasis:"test-plan",
    observations:[[initial, input, result], [initial, input]] });
  expect(h.prompts.find(p => p.includes("fails reproducibly"))).toContain(JSON.stringify(result));
});

test("유효하지 않은 테스트, 환경 오류, 불안정한 실패를 결함과 분리한다", async () => {
  offline();
  const h = harness({
    plan: prompt => {
      if (prompt.includes("fails reproducibly")) throw new Error("triage must not run");
      return componentOf(prompt) === "Button"
        ? cases(
          { behavior: "원격 호출", source: testFile("Button", "원격", "await fetch(\"https://example.com\");") },
          { behavior: "없는 모듈", source: testFile("Button", "MISSING_IMPORT") },
        )
        : cases(
          { behavior: "샌드박스 오류", source: testFile("Checkbox", "SANDBOX_DOWN") },
          { behavior: "불안정", source: testFile("Checkbox", "FLAKY") },
        );
    },
    run: (call, attempt) => {
      if (call.source.includes("MISSING_IMPORT")) return { status: "error", log: "error: 1 test file(s) failed outside any test:\n- src/components/Button/Button.harness.test.tsx: Error: Failed to resolve import \"./Missing\" from \"src/components/Button/Button.harness.test.tsx\"" };
      if (call.source.includes("SANDBOX_DOWN")) return { status: "error", log: "error: locked dependency install failed (exit 1)\n\n### install: exit 1 in 12.0s" };
      return attempt === 1 ? failLog("FLAKY") : passLog;
    },
  });

  const summary = await explore(h.ctx);
  const byBehavior = Object.fromEntries(h.cases().map(r => [r.behavior, r]));
  expect(byBehavior["원격 호출"]).toMatchObject({ classification: "invalid-test", reason: "network access" });
  expect(h.runs.some(r => r.source.includes("example.com"))).toBe(false);
  expect(byBehavior["없는 모듈"]).toMatchObject({ classification: "invalid-test", reason: "Failed to resolve import" });
  expect(byBehavior["샌드박스 오류"]).toMatchObject({ classification: "environment", reason: "error: locked dependency install failed (exit 1)" });
  expect(byBehavior["불안정"]).toMatchObject({ classification: "flaky", reason: "passed on rerun" });
  expect(summary.counts).toMatchObject({ "invalid-test": 2, environment: 1, flaky: 1, "reproducible-failure": 0 });
  expect(summary.newFindings).toEqual([]);

  // Same commit, same generated files: nothing is re-run.
  h.state.explore = { ...(h.state.explore as object), cursor: 0 };
  const runsBefore = h.runs.length;
  const repeat = await explore(h.ctx);
  expect(h.runs.length).toBe(runsBefore);
  expect(repeat.counts.duplicateCases).toBe(4);
});

// Synthetic GitHub blob for an allowlisted Carbon path; no upstream code is vendored.
const CHECKBOX_PATH = "carbon-design-system/carbon/packages/react/src/components/Checkbox/__tests__/Checkbox-test.tsx";
const CHECKBOX_TITLE = "renders a checkbox input";
const CHECKBOX_TEST = `it('${CHECKBOX_TITLE}', () => { expect(screen.getByRole('checkbox')).toBeInTheDocument(); });`;
const CHECKBOX_BLOB = createHash("sha1").update(`blob ${Buffer.byteLength(CHECKBOX_TEST)}\0${CHECKBOX_TEST}`).digest("hex");

function adaptingHarness() {
  return harness({
    plan: prompt => prompt.includes("Adapt one behavior") && componentOf(prompt) === "Checkbox"
      ? cases({ behavior: "네이티브 체크박스를 렌더링한다", source: testFile("Checkbox", "체크박스 렌더링", 'expect(document.querySelector("input")?.type).toBe("checkbox");'), upstreamTests: [CHECKBOX_TITLE] })
      : cases(),
    run: () => passLog,
  });
}

test("업스트림 브랜치에서 확인한 파일의 무결성을 검증하고 실제 커밋과 라이선스를 기록한다", async () => {
  offline({ [CHECKBOX_PATH]: { text: CHECKBOX_TEST, sha: CHECKBOX_BLOB } });
  const h = adaptingHarness();
  const summary = await explore(h.ctx);

  expect(summary.components).toEqual(["Button", "Checkbox"]);
  expect(h.prompts.find(p => p.includes("Adapt one behavior") && componentOf(p) === "Checkbox")).toContain(CHECKBOX_TITLE);
  const adapted = h.cases().find(r => r.origin === "adapted" && r.component === "Checkbox" && r.classification === "passed");
  expect(adapted).toMatchObject({
    classification: "passed",
    provenance: {
      system: "IBM Carbon", repo: "carbon-design-system/carbon", branch: "main", commit: FIXTURE_COMMIT,
      path: "packages/react/src/components/Checkbox/__tests__/Checkbox-test.tsx", blob: CHECKBOX_BLOB, license: "Apache-2.0",
      licensePath: "LICENSE", upstreamTests: [CHECKBOX_TITLE],
    },
  });
  expect(h.runs.find(r => r.component === "Checkbox")?.source).toStartWith(`// Adapted from IBM Carbon (carbon-design-system/carbon@${FIXTURE_COMMIT}`);
  // A missing upstream must not suppress the other mapped sources for the same component.
  expect(h.cases().filter(r => r.origin === "adapted" && r.component === "Button")).toMatchObject([
    { classification: "skipped", reason: "upstream: HTTP 404", provenance: { system: "Primer React" } },
    { classification: "skipped", reason: "upstream: HTTP 404", provenance: { system: "React Spectrum" } },
  ]);
});

test("GitHub가 보고한 blob과 다른 업스트림 내용은 적응하지 않는다", async () => {
  offline({ [CHECKBOX_PATH]: { text: CHECKBOX_TEST.replace("getByRole", "queryByRole"), sha: CHECKBOX_BLOB } });
  const h = adaptingHarness();
  await explore(h.ctx);

  expect(h.prompts.some(p => p.includes("Adapt one behavior"))).toBe(false);
  expect(h.runs).toEqual([]);
  expect(h.cases().find(r => r.component === "Checkbox" && (r.provenance as {system?: string}|undefined)?.system === "IBM Carbon")?.reason).toStartWith("upstream: provenance mismatch");
});

test("같은 컴포넌트의 모든 업스트림을 한 번에 검증하고 다음 탐색에서 브랜치 변경을 반영한다", async () => {
  const fixtures = {
    "primer/react/packages/react/src/Button/__tests__/Button.test.tsx": { text: "it('uses a native button', () => {});" },
    "adobe/react-spectrum/packages/@adobe/react-spectrum/test/button/Button.test.js": { text: "it('exposes its accessible name', () => {});" },
  };
  const h = harness({
    plan: prompt => {
      if (componentOf(prompt) !== "Button" || !prompt.includes("Adapt one behavior")) return cases();
      const spectrum = prompt.includes("exposes its accessible name");
      const title = spectrum ? "접근 가능한 이름을 노출한다" : "네이티브 버튼을 렌더링한다";
      return cases({ behavior: title, source: testFile("Button", title, spectrum
        ? 'expect(document.querySelector("button")).toHaveAccessibleName("COMMITTED_BUTTON");'
        : 'expect(document.querySelector("button")).toBeInstanceOf(HTMLButtonElement);') });
    },
    run: () => passLog,
  });
  for (const commit of ["1".repeat(40), "2".repeat(40)]) {
    offline(fixtures, commit);
    fetchSpy.mockClear();
    h.reports.length = 0;
    h.state.explore = { ...(h.state.explore as object), cursor: 0 };
    const summary = await explore(h.ctx);
    expect(summary.counts.passed).toBe(2);
    expect(h.cases().filter(r => r.component === "Button" && r.classification === "passed")).toMatchObject([
      { provenance: { system: "Primer React", branch: "main", commit } },
      { provenance: { system: "React Spectrum", branch: "main", commit } },
    ]);
    const urls = fetchSpy.mock.calls.map(([input]) => String(input));
    for (const repo of ["primer/react", "adobe/react-spectrum"]) {
      expect(urls.filter(url => url.endsWith(`/${repo}/git/ref/heads/main`))).toHaveLength(1);
      expect(urls.filter(url => url.endsWith(`/${repo}/license?ref=${commit}`))).toHaveLength(1);
      expect(urls.filter(url => url.includes(`/${repo}/contents/`) && url.endsWith(`?ref=${commit}`))).toHaveLength(2);
    }
  }
});

test("추가된 스타일드 시스템의 태그·레이블 사례를 고정된 커밋에서 가져온다", async () => {
  offline({
    "ant-design/ant-design/components/tag/__tests__/index.test.tsx": { text: "it('renders a tag label', () => {});" },
    "mantinedev/mantine/packages/@mantine/core/src/components/Input/InputLabel/InputLabel.test.tsx": { text: "it('renders a label element', () => {});" },
  });
  put("src/components/Tag/Tag.tsx", "export function Tag() { return <span>TAG</span>; }\n");
  git("add", "src/components/Tag/Tag.tsx");
  git("commit", "-q", "-m", "add styled tag fixture");
  const h = harness({
    state: { explore: { cursor: 2 } },
    plan: prompt => {
      const name = componentOf(prompt);
      if (!prompt.includes("Adapt one behavior")) return cases();
      if (name === "Label") return cases({ behavior: "label 요소 렌더링", source: testFile("Label", "label 요소 렌더링", 'expect(document.querySelector("label")).toBeInTheDocument();') });
      if (name === "Tag") return cases({ behavior: "태그 본문 렌더링", source: testFile("Tag", "태그 본문 렌더링", 'expect(document.querySelector("span")).toHaveTextContent("TAG");') });
      return cases();
    },
    run: () => passLog,
  });
  await explore({ ...h.ctx, sha: git("rev-parse", "HEAD") });
  expect(h.cases().filter(r => r.classification === "passed")).toMatchObject([
    { component: "Label", origin: "adapted", provenance: { system: "Mantine", branch: "master", commit: FIXTURE_COMMIT } },
    { component: "Tag", origin: "adapted", provenance: { system: "Ant Design", branch: "master", commit: FIXTURE_COMMIT } },
  ]);
});
