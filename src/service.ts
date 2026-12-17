import {resolve,join} from 'node:path';
import {reviewDocs,type CachedReview} from './docs-review';
import {command,plan,recent,withState} from './runtime';
import {explore} from './explore';
import {review} from './review';
import {regressions} from './regressions';
import {loadButtonDesignRecord} from './button-evidence';
import {run} from './sandbox';
import {scheduledSkillEval} from './skill-eval';
import type {RunOptions} from './types';

interface Policy {mode:'off'|'read'|'comment'; skillEval:boolean}
export function policy(env:Readonly<Record<string,string|undefined>>):Policy{
  const mode=env.DALEUI_PR_MODE??'off';
  if(mode!=='off'&&mode!=='read'&&mode!=='comment')throw Error('DALEUI_PR_MODE must be off, read or comment');
  const skillEval=env.DALEUI_SKILL_EVAL??'1';
  if(skillEval!=='0'&&skillEval!=='1')throw Error('DALEUI_SKILL_EVAL must be 0 or 1');
  return {mode,skillEval:skillEval==='1'};
}
export function schedules(config:Policy,jobs:{explore:()=>Promise<unknown>;review:(publish:boolean)=>Promise<unknown>;skillEval:()=>Promise<unknown>}){
  const tasks=[{name:'explore',minutes:60,run:jobs.explore}];
  if(config.mode!=='off')tasks.push({name:'review',minutes:15,run:()=>jobs.review(config.mode==='comment')});
  if(config.skillEval)tasks.push({name:'skill-eval',minutes:60,run:jobs.skillEval});
  return tasks;
}
if(import.meta.main){
  const config=policy(process.env);
  const root=resolve(import.meta.dir,'..'),repo=resolve(process.env.DALEUI_REPO??join(root,'../daleui')),dir=resolve(process.env.DALEUI_STATE_DIR??join(root,'.harness'));
  const common={repo,plan,run:(sha:string,options:RunOptions)=>run(repo,sha,options)};
  const jobs=schedules(config,{
    explore:()=>withState(dir,'explore',async ctx=>{
      await command('git',['-C',repo,'fetch','--no-tags','origin','+HEAD:refs/harness/explore-head']);
      const sha=await command('git',['-C',repo,'rev-parse','--verify','refs/harness/explore-head^{commit}']);
      return explore({...common,...ctx,sha});
    }),
    review:publish=>withState(dir,'review',ctx=>review({...common,...ctx,publish,regressions:regressions(join(root,'cases')),buttonDesign:loadButtonDesignRecord(process.env.DALEUI_BUTTON_DESIGN_RECORD)})),
    skillEval:async()=>{
      const evalDir=join(dir,'evals');
      const result=await withState(evalDir,'review',ctx=>scheduledSkillEval(ctx,{repo,dir:evalDir}));
      if(result && result.outcome!=='pass') console.error(`skill-eval: ${result.outcome}: ${result.output}`);
    },
  });
  const docsDir = join(dir,'docs');
  if(config.mode!=='off')jobs.push({name:'docs-review',minutes:15,run:()=>{
    let cache:CachedReview[]|undefined;
    return withState(docsDir,'review',ctx=>reviewDocs({...ctx,publish:config.mode==='comment',
      cached:()=>cache ??= recent(docsDir,'review',200).map(row=>row.body as CachedReview),
    }));
  }});
  await Promise.all(jobs.map(async job=>{for(;;){
    try {await job.run();}catch(e){console.error(`${job.name}: ${e instanceof Error?e.message:String(e)}`);}
    await Bun.sleep(job.minutes*60_000);
  }}));
}
