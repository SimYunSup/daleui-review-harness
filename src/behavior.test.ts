import {expect, test} from 'bun:test';
import {instrument, observations} from './behavior';

const marker = 'daleui:fixture:';
// Execute only this local fixture. The sandbox runs generated PR tests, never the host.
const toggle = `
let checked = false;
const click = async () => { await Promise.resolve(); checked = !checked; };
daleState('initial', '선택', checked, false);
await daleInput('클릭', click);
daleState('result', '선택', checked, true);
await daleInput('다시 클릭', click);
daleState('return', '선택', checked, false);`;

test('비동기 입력이 끝난 뒤 관찰한 값과 실제 복귀 순서를 기록한다', () => {
  const run = Bun.spawnSync(['bun', '-e', instrument(toggle, marker)]);
  expect(run.exitCode).toBe(0);
  expect(observations(run.stdout.toString(), marker)).toEqual([
    {stage:'initial', label:'선택', actual:false, expected:false},
    {stage:'input', label:'클릭'},
    {stage:'result', label:'선택', actual:true, expected:true},
    {stage:'input', label:'다시 클릭'},
    {stage:'return', label:'선택', actual:false, expected:false},
  ]);
});

test('결과 불일치 시 실제값을 남기고 중단한다. 다른 실행의 복귀나 손상된 출력은 무시한다', () => {
  const run = Bun.spawnSync(['bun', '-e', instrument(toggle.replace('!checked', 'false'), marker)]);
  expect(run.exitCode).not.toBe(0);
  const output = `${run.stdout}daleui:other:{"stage":"return","label":"선택","actual":false,"expected":false}\n${marker}{"stage":"return","label":"선택"}\n${marker}broken`;
  expect(observations(output, marker)).toEqual([
    {stage:'initial', label:'선택', actual:false, expected:false},
    {stage:'input', label:'클릭'},
    {stage:'result', label:'선택', actual:false, expected:true},
  ]);
});
