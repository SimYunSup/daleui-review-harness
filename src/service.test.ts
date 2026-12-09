import {expect,test} from 'bun:test';
import {policy,schedules} from './service';

test('default performs no PR access; read permission cannot post comments',async()=>{
  for(const [mode,expected] of [[undefined,['explore']],['read',['explore','read']],['comment',['explore','comment']]] as const){
    const events:string[]=[];
    const jobs=schedules(policy({DALEUI_PR_MODE:mode,DALEUI_SKILL_EVAL:'0'}),{explore:async()=>events.push('explore'),review:async publish=>events.push(publish?'comment':'read'),skillEval:async()=>events.push('skill-eval')});
    for(const job of jobs)await job.run();
    expect(events).toEqual([...expected]);
  }
  expect(()=>policy({DALEUI_PR_MODE:'auto'})).toThrow();
});

test('skill eval is enabled by default without enabling PR review',async()=>{
  const events:string[]=[];
  const jobs=schedules(policy({}),{
    explore:async()=>events.push('explore'),
    review:async()=>events.push('review'),
    skillEval:async()=>events.push('skill-eval'),
  });
  expect(jobs.map(({name,minutes})=>[name,minutes])).toEqual([['explore',60],['skill-eval',60]]);
  for(const job of jobs)await job.run();
  expect(events).toEqual(['explore','skill-eval']);
  expect(()=>policy({DALEUI_SKILL_EVAL:'true'})).toThrow('DALEUI_SKILL_EVAL must be 0 or 1');
});
