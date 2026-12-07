import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {withState,recent} from './runtime';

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
