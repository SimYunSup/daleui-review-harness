import {expect, test} from 'bun:test';
import {switchRuns} from './switch-goal';

const off = {
  parent: null, requests: [], resets: 0, focused: false, checked: false, accessible: false,
  ariaChecked: null, track: 'unchecked', thumb: 'left', offset: -10, form: [], background: 'gray', outline: 'none',
};
const on = {...off, checked: true, accessible: true, track: 'checked', thumb: 'right', offset: 10,
  form: [['notifications', 'on']], background: 'blue'};
const held = {...off, parent: false, requests: [true], focused: true};
const approved = {...on, parent: true, requests: [true]};
const request = [{...off, parent: false}, {...off, parent: false, focused: true}];

test('a held parent can keep FormData and the thumb stable while the accessible input flips', () => {
  const diverged = {...held, checked: true, accessible: true};
  const attempt = [[], [...request, diverged, approved], [], []];
  const run = switchRuns([attempt, attempt]).runs[2];
  expect(run.classification).toBe('reproducible-failure');
  expect(run.steps[2]).toMatchObject({status: 'fail', differences: ['checked', 'accessible']});
  expect(run.steps[3].status).toBe('pass');

  const repeat = [[], [...request, {...held, ariaChecked: 'true'}, approved], [], []];
  const changed = switchRuns([attempt, repeat]).runs[3];
  expect(changed.steps[2]).toMatchObject({status: 'fail', differences: ['aria-checked']});
  expect(changed.classification).toBe('flaky');
});

test('a repeated browser error is not a reproduced failure and later inputs stay unobserved', () => {
  const attempt = [[off, {error: 'page closed'}], [], [], []];
  const {runs, missedBranches} = switchRuns([attempt, attempt]);
  expect(runs[0].classification).toBe('environment');
  expect(runs[0].steps.map(s => s.status)).toEqual(['pass', 'error', 'skipped', 'skipped']);
  expect(missedBranches).toContain(`${runs[0].name}: Space로 전환`);
});

test('an actual reset that leaves the value changed is diagnostic, not an invented contract violation', () => {
  const attempt = [[], [], [], [on, {...on, focused: true}, {...off, focused: true, requests: [false]},
    {...off, requests: [false], resets: 1}]];
  const reset = switchRuns([attempt, attempt]).runs[6].steps[3];
  expect(reset.status).toBe('observed');
  expect(reset.actual).toContain('초기 상태와 불일치');
});
