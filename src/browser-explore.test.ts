import assert from 'node:assert/strict';
import {test} from 'node:test';
import {exploreBrowser, historyOf, type Profile} from './browser-explore';
import {compareHistory, parseSuite} from './browser-history';

const profile: Profile = {engine: 'chromium', persona: 'keyboard', contrast: 'no-preference', reducedMotion: 'no-preference', width: 900, height: 600};
const settings = {component:'Checkbox',profile,steps:5,history:[],mode:'agent' as const};
const choice = async () => JSON.stringify({choice:0, goal:'선택', expect:'선택 상태 변경'});

// State/action fixtures describe the public browser protocol. No test executes supplied page code.
function controls(diverge = false) {
  let state = 'start', replay = false;
  const actions: string[] = [];
  const exchange = async (command: unknown) => {
    const {op, action} = command as {op:string; action:string};
    if (op === 'reset') { state = 'start'; replay = true; }
    if (op === 'act') {
      actions.push(action);
      if (action === 'Tab') state = 'focused';
      if (action === 'Space') state = replay && diverge ? 'flaky' : 'broken';
    }
    return {id:state,story:'Basic',dom:state,aria:'checkbox',visual:'visible',screenshot:'iVBORw0KGgo=',
      actions:state==='start' ? ['Shift+Tab','Tab'] : state==='focused' ? ['Space'] : [],
      issues:state==='broken' ? ['checked-formdata-mismatch'] : []};
  };
  return {actions,exchange};
}

test('a no-op cannot loop, discovered controls are followed and verification asks no model',async()=>{
  const ui=controls();
  const [run]=await exploreBrowser(ui.exchange,{...settings,plan:choice});
  assert.deepEqual(ui.actions,['Shift+Tab','Tab','Space','Shift+Tab','Tab','Space']);
  assert.equal(run.modelCalls,3);
  assert.equal(run.classification,'reproducible-failure');
  const other=controls(true);
  const [flaky]=await exploreBrowser(other.exchange,{...settings,plan:choice});
  assert.equal(flaky.classification,'flaky');
  assert.equal(historyOf(flaky).complete,false);
});

test('unavailable action cannot execute and an interrupted observation never counts as a verified run',async()=>{
  const ui=controls();
  const [run]=await exploreBrowser(ui.exchange,{...settings,plan:async()=>'{"choice":9,"goal":"x","expect":"y"}'});
  assert.deepEqual(ui.actions,[]);
  assert.equal(run.classification,'environment');
  assert.ok(run.missedBranches.includes('start → Tab'));
  assert.equal(historyOf(run).complete,false);
});

test('an unvisited failure stays unverified, a verified return is distinguishable from a new issue',async()=>{
  const ui=controls();
  const [run]=await exploreBrowser(ui.exchange,{...settings,mode:'robot',plan:async()=>assert.fail('robot called a model')});
  const failed=historyOf(run);
  const fixed=structuredClone(failed);
  fixed.steps.at(-1)!.issues=[];
  const incomplete={...fixed,steps:fixed.steps.slice(0,-1)};
  assert.equal(compareHistory([failed],[incomplete]).resolved.length,0);
  assert.match(compareHistory([failed],[incomplete]).unverified[0],/Space: checked-formdata-mismatch/);
  assert.match(compareHistory([failed],[fixed]).resolved[0],/Space: checked-formdata-mismatch/);
  assert.match(compareHistory([failed,fixed],[failed]).recurring[0],/Space: checked-formdata-mismatch/);
  assert.match(compareHistory([],[failed]).added[0],/Space: checked-formdata-mismatch/);
  const next=controls();
  await exploreBrowser(next.exchange,{...settings,mode:'robot',history:[{...failed,steps:failed.steps.slice(0,2)}],steps:2,plan:choice});
  assert.equal(next.actions[0],'Tab');
});

test('model-free replay rejects a suite with no checkable path',()=>{
  assert.throws(()=>parseSuite('// daleui-browser '+JSON.stringify({component:'Checkbox',sha:'a'.repeat(40),paths:[]})),/Invalid browser suite/);
});
