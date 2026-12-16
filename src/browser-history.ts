import {profileKey, type History} from './browser-explore';

type Trace = Pick<History, 'profile' | 'story' | 'steps'>;
interface Suite {component: string; sha: string; paths: Trace[]}

// Only call a problem fixed when the same inputs reached the same checkpoint in a stable rerun.
export function compareHistory(previous: History[], current: History[]) {
  const open = new Map<string, string[]>();
  const seen = new Set<string>();
  const checked = new Map<string, string[]>();
  const changed: string[] = [];
  const priorStates = new Map<string, string>();
  for (const batch of [previous, current]) {
    for (const path of batch) {
      if (!path.complete) continue;
      let prefix = `${profileKey(path.profile)} · ${path.story}`;
      for (const {action, issues, id} of path.steps) {
        prefix += ` → ${action}`;
        if (batch === previous) {
          priorStates.set(prefix, id);
          if (issues.length) open.set(prefix, issues);
          else open.delete(prefix);
          for (const issue of issues) seen.add(`${prefix}: ${issue}`);
        } else {
          if (priorStates.has(prefix) && priorStates.get(prefix) !== id) changed.push(prefix);
          checked.set(prefix, issues);
        }
      }
    }
  }
  const added: string[] = [], resolved: string[] = [], recurring: string[] = [], unverified: string[] = [];
  for (const [key, issues] of checked) {
    for (const issue of issues) {
      const label = `${key}: ${issue}`;
      (seen.has(label) ? recurring : added).push(label);
    }
  }
  for (const [key, issues] of open) {
    for (const issue of issues) {
      const label = `${key}: ${issue}`;
      if (!checked.has(key)) unverified.push(label);
      else if (!checked.get(key)!.includes(issue)) resolved.push(label);
    }
  }
  return {added, resolved, recurring, unverified, changed};
}

// Never execute a file selected on the host. Recompile its data against the harness-owned driver.
export function compileTest(worker: string, suite: Suite) {
  const boundary = worker.indexOf('// IPC');
  if (boundary < 0) throw Error('Browser driver has no test boundary');
  const payload = JSON.stringify(suite);
  return `// daleui-browser ${payload}
// Run with bun run explore:browser --replay <this-file>. Requires the bundled Git snapshot in Docker.
${worker.slice(0, boundary)}
import {test as browserTest} from 'node:test';
import {strict as verifyTrace} from 'node:assert';
const suiteData = ${payload};
for (const path of suiteData.paths) {
  browserTest(suiteData.component + ' · ' + path.story + ' · ' + path.profile.engine + '/' + path.profile.persona, async () => {
    try {
      for (const [i, step] of path.steps.entries()) {
        const command = i === 0 ? {op: 'mount', profile: path.profile, story: path.story} : {op: 'act', action: step.action};
        const result = await dispatch(command);
        if (result.error) throw Error(result.error);
        verifyTrace.equal(result.story, path.story);
        verifyTrace.deepEqual(result.issues, [], 'Issue at ' + step.action + ': ' + result.issues.join(', '));
        if (!step.issues.length) verifyTrace.equal(result.id, step.id, 'State changed after ' + step.action);
      }
    } finally { await close(); }
  });
}
`;
}

export function parseSuite(source: string): Suite {
  const line = source.split('\n', 1)[0];
  const tag = '// daleui-browser ';
  if (!line.startsWith(tag) || line.length > 1024 * 1024) throw Error('Expected a generated browser test');
  const suite = JSON.parse(line.slice(tag.length));
  if (!/^[A-Z][A-Za-z0-9]*$/.test(suite.component) || !/^[0-9a-f]{40}$/.test(suite.sha) ||
      !Array.isArray(suite.paths) || !suite.paths.length || suite.paths.length > 96) throw Error('Invalid browser suite');
  for (const path of suite.paths) {
    const p = path.profile;
    if (!p || !['chromium','webkit','firefox'].includes(p.engine) || !['mouse','touch','keyboard'].includes(p.persona) ||
        !['more','no-preference'].includes(p.contrast) || !['reduce','no-preference'].includes(p.reducedMotion) ||
        ![p.width,p.height].every(n => Number.isInteger(n) && n >= 240 && n <= 2048) ||
        typeof path.story !== 'string' || !path.story || path.story.length > 128 || !Array.isArray(path.steps) ||
        !path.steps.length || path.steps.length > 32 || path.steps[0].action !== 'mount' ||
        path.steps.some((s: Trace['steps'][number]) => typeof s.id !== 'string' || !s.id ||
          typeof s.action !== 'string' || !Array.isArray(s.issues))) throw Error('Invalid browser trace');
  }
  return suite;
}
