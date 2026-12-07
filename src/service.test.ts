import {expect,test} from 'bun:test';
import {policy,schedules} from './service';

test('default performs no PR access; read permission cannot post comments',async()=>{
  for(const [mode,expected] of [[undefined,['explore']],['read',['explore','read']],['comment',['explore','comment']]] as const){
    const events:string[]=[];
    const jobs=schedules(policy({DALEUI_PR_MODE:mode}),{explore:async()=>events.push('explore'),review:async publish=>events.push(publish?'comment':'read')});
    for(const job of jobs)await job.run();
    expect(events).toEqual([...expected]);
  }
  expect(()=>policy({DALEUI_PR_MODE:'auto'})).toThrow();
});
