type Value = string | boolean | number | null;
export type Observation =
  | {stage: 'input'; label: string}
  | {stage: 'initial' | 'result' | 'return'; label: string; actual: Value; expected: Value};

export const behaviorRules = `For interactive contracts, test one continuous journey in the same render. Use these harness helpers (provided at runtime; do not import, define or mock them):
- daleState("initial", "checked", input.checked, false) asserts an observed scalar against the documented expectation. Use a short Korean label; values must be string, boolean, finite number or null.
- await daleInput("레이블 클릭", () => user.click(label)) performs and records an actual input. Use @testing-library/user-event; never simulate the result by mutating the DOM.
- daleState("result", label, actual, expected) checks the observable effect (including unchanged state if input is rejected). Check the relevant value, event count, ARIA, focus or FormData independently.
- Only for reversible contracts, perform the documented reverse action with daleInput (e.g. Escape, toggle again, reset or a controlled parent update), then daleState("return", label, actual, expected) to check restoration. Do not assume reset, focus return or reversibility.
Use real reads at each step, not literal actuals or descriptions of what should happen. For static contracts test only the applicable assertion; do not manufacture interaction. Never claim unexecuted steps.`;

// Only the isolated Vitest process executes these helpers. Keep raw test labels and
// values as diagnostic data, never as authority for publication or a test verdict.
export function instrument(source: string, marker: string): string {
  return `${source}
function daleState(stage, label, actual, expected) {
  const scalar = v => v === null || typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v);
  if (!scalar(actual) || !scalar(expected)) throw new TypeError('daleState requires scalar values');
  console.log('${marker}' + JSON.stringify({stage, label, actual, expected}));
  if (actual !== expected) throw new Error(stage + ' ' + label + ': expected ' + JSON.stringify(expected) + ', received ' + JSON.stringify(actual));
}
async function daleInput(label, perform) {
  await perform();
  console.log('${marker}' + JSON.stringify({stage: 'input', label}));
}
`;
}

export function observations(stdout: string, marker: string): Observation[] {
  const steps: Observation[] = [];
  const scalar = (v: unknown): v is Value => v === null || typeof v === 'boolean' || Number.isFinite(v) || (typeof v === 'string' && v.length <= 300);
  let pos = 0;
  while (steps.length < 32 && (pos = stdout.indexOf(marker, pos)) !== -1) {
    pos += marker.length;
    const end = stdout.indexOf('\n', pos);
    const line = stdout.slice(pos, end < 0 ? undefined : end);
    if (line.length > 2048) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (typeof record?.label !== 'string' || !record.label.trim() || record.label.length > 120) continue;
    const {stage, label, actual, expected} = record;
    if (stage === 'input') steps.push({stage, label});
    else if ((stage === 'initial' || stage === 'result' || stage === 'return') && scalar(actual) && scalar(expected)) {
      steps.push({stage, label, actual, expected});
    }
  }
  return steps;
}
