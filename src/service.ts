import {resolve,join} from 'node:path';
import {reviewDocs,type CachedReview} from './docs-review';
import {command,plan,recent,withState} from './runtime';
import {explore} from './explore';
import {review} from './review';
import {mentionPoller,reviewLane} from './review-mentions';
import {regressions} from './regressions';
import {loadButtonDesignRecord} from './button-evidence';
import {run, withExplorationSnapshot} from './sandbox';
import {scheduledBrowser} from './browser-runner';
import {scheduledSkillEval} from './skill-eval';

interface Policy {mode:'off'|'read'|'comment'; skillEval:boolean; browser:boolean}
export function policy(env:Readonly<Record<string,string|undefined>>):Policy{
  const mode=env.DALEUI_PR_MODE??'off';
  if(mode!=='off'&&mode!=='read'&&mode!=='comment')throw Error('DALEUI_PR_MODE must be off, read or comment');
  const enabled=(key: string)=>{
    const value=env[key]??'1';
    if(value!=='0'&&value!=='1')throw Error(`${key} must be 0 or 1`);
    return value==='1';
  };
  return {mode,skillEval:enabled('DALEUI_SKILL_EVAL'),browser:enabled('DALEUI_BROWSER_EXPLORE')};
}
export function schedules(config:Policy,jobs:{explore:()=>Promise<unknown>;browser:()=>Promise<unknown>;review:(publish:boolean)=>Promise<unknown>;skillEval:()=>Promise<unknown>}){
  const tasks=[{name:'explore',minutes:60,run:jobs.explore}];
  if(config.browser)tasks.push({name:'browser',minutes:15,run:jobs.browser});
  if(config.mode!=='off')tasks.push({name:'review',minutes:15,run:()=>jobs.review(config.mode==='comment')});
  if(config.skillEval)tasks.push({name:'skill-eval',minutes:60,run:jobs.skillEval});
  return tasks;
}
export async function runSweep(track:'explore'|'browser', repo:string, dir:string) {
  const ref=`refs/harness/${track}-head`;
  let sha: string | undefined;
  try {
    await command('git',['-C',repo,'fetch','--no-tags','--no-write-fetch-head','origin',`+HEAD:${ref}`]);
    sha=await command('git',['-C',repo,'rev-parse','--verify',`${ref}^{commit}`]);
    await withExplorationSnapshot(repo,sha,seed=>withState(dir,track,async ctx=>{
      if(track==='browser'){
        const summary=await scheduledBrowser(dir,seed,ctx.report);
        ctx.report(summary);
        console.log(`browser: ${summary.component} · ${seed.sha} · install ${seed.installMs}ms · ${summary.runs.map(r=>`${r.name}: ${r.classification}`).join(', ')}`);
      }else{
        const summary=await explore({...ctx,repo,sha:seed.sha,plan,run:(rev,options)=>run(repo,rev,options,seed)});
        console.log(`explore: ${summary.components.join(', ')} · ${seed.sha} · install ${seed.installMs}ms · ${summary.runs} runs`);
      }
    }));
  }catch(error){
    // Record a setup failure separately so a partial sweep never advances the cursor.
    await withState(dir,track,async ctx=>ctx.report({kind:`${track}-error`,sha,error:String(error).slice(-2000)}));
    throw error;
  }
}

if(import.meta.main){
  const config=policy(process.env);
  const root=resolve(import.meta.dir,'..'),repo=resolve(process.env.DALEUI_REPO??join(root,'../daleui')),dir=resolve(process.env.DALEUI_STATE_DIR??join(root,'.harness'));
  const publish=config.mode==='comment', docsDir=join(dir,'docs');
  const code=reviewLane(mentionedPr=>withState(dir,'review',ctx=>review({...ctx,repo,plan,mentionedPr,
    run:(sha,options)=>run(repo,sha,options),publish,regressions:regressions(join(root,'cases')),
    buttonDesign:loadButtonDesignRecord(process.env.DALEUI_BUTTON_DESIGN_RECORD)})));
  const docs=reviewLane(mentionedPr=>{
    let cache:CachedReview[]|undefined;
    return withState(docsDir,'review',ctx=>reviewDocs({...ctx,publish,mentionedPr,
      cached:()=>cache ??= recent(docsDir,'review',200).map(row=>row.body as CachedReview),
    }));
  });
  const jobs=schedules(config,{
    explore:()=>runSweep('explore',repo,dir),
    browser:()=>runSweep('browser',repo,dir),
    review:()=>code(),
    skillEval:async()=>{
      const evalDir=join(dir,'evals');
      const result=await withState(evalDir,'review',ctx=>scheduledSkillEval(ctx,{repo,dir:evalDir}));
      if(result && result.outcome!=='pass') console.error(`skill-eval: ${result.outcome}: ${result.output}`);
    },
  });
  if(config.mode!=='off')jobs.push({name:'docs-review',minutes:15,run:()=>docs()});
  const loops=jobs.map(async job=>{for(;;){
    try {await job.run();}catch(e){console.error(`${job.name}: ${e instanceof Error?e.message:String(e)}`);}
    await Bun.sleep(job.minutes*60_000);
  }});
  if (publish) {
    const poll=mentionPoller((repo,pr)=>{
      const enqueue=repo==='DaleStudy/daleui' ? code : docs;
      void enqueue(pr).catch(error=>console.error(`mention ${repo}#${pr}: ${error}`));
    });
    loops.push((async()=>{for (;;) await Bun.sleep(1000*await poll());})());
  }
  await Promise.all(loops);
}
