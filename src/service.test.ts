import {expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recent,withState} from './runtime';
import {policy,runSweep,schedules} from './service';

test('default performs no PR access; read permission cannot post comments',async()=>{
  for(const [mode,expected] of [[undefined,['explore','browser']],['read',['explore','browser','read']],['comment',['explore','browser','comment']]] as const){
    const events:string[]=[];
    const jobs=schedules(policy({DALEUI_PR_MODE:mode,DALEUI_SKILL_EVAL:'0'}),{explore:async()=>events.push('explore'),browser:async()=>events.push('browser'),review:async publish=>events.push(publish?'comment':'read'),skillEval:async()=>events.push('skill-eval')});
    for(const job of jobs)await job.run();
    expect(events).toEqual([...expected]);
  }
  expect(()=>policy({DALEUI_PR_MODE:'auto'})).toThrow();
});

test('skill eval is enabled by default without enabling PR review',async()=>{
  const events:string[]=[];
  const actions={
    explore:async()=>events.push('explore'),
    browser:async()=>events.push('browser'),
    review:async()=>events.push('review'),
    skillEval:async()=>events.push('skill-eval'),
  };
  const jobs=schedules(policy({}),actions);
  expect(jobs.map(({name,minutes})=>[name,minutes])).toEqual([['explore',60],['browser',60],['skill-eval',60]]);
  for(const job of jobs)await job.run();
  expect(events).toEqual(['explore','browser','skill-eval']);
  expect(schedules(policy({DALEUI_BROWSER_EXPLORE:'0'}),actions).map(job=>job.name)).toEqual(['explore','skill-eval']);
  expect(()=>policy({DALEUI_SKILL_EVAL:'true'})).toThrow('DALEUI_SKILL_EVAL must be 0 or 1');
  expect(()=>policy({DALEUI_BROWSER_EXPLORE:'true'})).toThrow('DALEUI_BROWSER_EXPLORE must be 0 or 1');
});

test('a browser fetch failure is recorded without blocking or consuming a Vitest sweep',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'daleui-browser-failure-'));
  try {
    await withState(dir,'explore',async ctx=>{
      await expect(runSweep('browser',join(dir,'missing-checkout'),dir)).rejects.toThrow('git exited');
      ctx.report({kind:'explore-sweep',runs:2});
    });
    expect(recent(dir,'browser')[0].body).toMatchObject({kind:'browser-error',error:expect.stringContaining('git exited')});
    expect(recent(dir,'explore').map(row=>row.body)).toEqual([{kind:'explore-sweep',runs:2}]);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
