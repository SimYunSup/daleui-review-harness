import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {withState,recent,plan} from './runtime';

test('external adapter receives untrusted text only on stdin and cannot silently fall back',async()=>{
  const previous=process.env.HARNESS_AI_COMMAND;
  try {
    process.env.HARNESS_AI_COMMAND=JSON.stringify([process.execPath,'-e',
      'const s=await Bun.stdin.text();console.log(JSON.stringify([s.includes("No tools"),s.split("\\n\\n").at(-1),process.argv.at(-1)]))','two words']);
    const input='버튼 $(echo unsafe) \"quoted\"';
    expect(JSON.parse(await plan(input))).toEqual([true,input,'two words']);
    process.env.HARNESS_AI_COMMAND='[]';
    await expect(plan(input)).rejects.toThrow('HARNESS_AI_COMMAND');
    process.env.HARNESS_AI_COMMAND=JSON.stringify([process.execPath,'-e','process.exit(0)']);
    await expect(plan(input)).rejects.toThrow('empty response');
  } finally {
    if(previous===undefined)delete process.env.HARNESS_AI_COMMAND;
    else process.env.HARNESS_AI_COMMAND=previous;
  }
});

test('review can complete while exploration is in flight; aborted exploration does not consume cases',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'daleui-store-'));
  try {
    await expect(withState(dir,'explore',async({state,report})=>{
      state.done=['case-1'];report({trial:'not finished'});
      await withState(dir,'review',async({state,report})=>{state.head='first';report({pr:1});});
      throw Error('interrupted');
    })).rejects.toThrow('interrupted');
    expect(recent(dir,'review')[0].body).toEqual({pr:1});
    await withState(dir,'explore',async({state,report})=>{expect(state.done).toBeUndefined();report({trial:'recovered'});});
    expect(recent(dir,'explore').map(r=>r.body)).toEqual([{trial:'recovered'}]);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
