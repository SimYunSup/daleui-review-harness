import {createHash} from 'node:crypto';
import {appendFile, mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {command, plan, planModel} from './runtime';
import type {StateContext} from './types';

const variants = ['none','llms','skill'] as const;
type Variant = typeof variants[number];
type EvalCase = {id:string; slice:'explicit'|'implicit'|'negative'; prompt:string; component:string|null; requirements:(string|null)[]};
const datasetPath = join(import.meta.dir,'../evals/skill-selection.json');
const schemaVersion = 1;
const dayMs = 24 * 60 * 60_000;
const instructions = `Choose a DaleUI component for the user request. If the request is not a DaleUI UI task, set both fields to null. Otherwise give its exact exported component name and, only if requested, the exact prop name or value asked for. Return only a JSON object with exactly the keys "component" and "requirement"; each value must be a string or null. Do not return explanations or Markdown.`;

function grade(raw:string, expected:EvalCase) {
  let answer:unknown;
  try {answer = JSON.parse(raw);} catch {return {status:'invalid-response'} as const;}
  if (!answer || typeof answer !== 'object' || !('component' in answer) || !('requirement' in answer) || Object.keys(answer).length !== 2 ||
      (answer.component !== null && typeof answer.component !== 'string') || (answer.requirement !== null && typeof answer.requirement !== 'string')) {
    return {status:'invalid-response'} as const;
  }
  const checks = {component:answer.component === expected.component, requirement:expected.requirements.includes(answer.requirement)};
  return {status:checks.component && checks.requirement ? 'pass' : 'fail', checks,
    scope:answer.component === null && expected.component !== null ? 'missed' : answer.component !== null && expected.component === null ? 'over-applied' : 'correct'} as const;
}

type Counts = {pass:number; fail:number; invalid:number; errors:number; missed:number; overApplied:number; elapsedMs:number};
const counts = ():Counts => ({pass:0,fail:0,invalid:0,errors:0,missed:0,overApplied:0,elapsedMs:0});

export async function runSkillEval({repo, ref, dir, caseId}: {repo:string; ref:string; dir:string; caseId?:string}, answer = plan) {
  const dataset = await readFile(datasetPath,'utf8');
  const allCases = JSON.parse(dataset) as EvalCase[];
  if (new Set(allCases.map(c=>c.id)).size !== allCases.length) throw Error('Duplicate skill eval case ID');
  const cases = caseId === undefined ? allCases : allCases.filter(c=>c.id === caseId);
  if (!cases.length) throw Error(caseId === undefined ? 'No skill eval cases' : `Unknown skill eval case: ${caseId}`);
  const git = (args:string[]) => command('git',['-C',repo,...args]);
  const revision = await git(['rev-parse','--verify','--end-of-options',`${ref}^{commit}`]);
  const [llms, skill] = await Promise.all([git(['show',`${revision}:llms.txt`]),git(['show',`${revision}:skills/daleui/SKILL.md`])]);
  const references: Record<Variant,string> = {none:'',llms,skill};
  const startedAt = new Date().toISOString();
  const metadata = {schemaVersion,revision,model:planModel(),datasetHash:createHash('sha256').update(dataset).digest('hex'),instructions,startedAt,caseIds:cases.map(c=>c.id)};
  await mkdir(dir,{recursive:true});
  const output = await mkdtemp(join(dir,'skill-'));
  const tracePath = join(output,'trace.jsonl');
  await writeFile(tracePath,JSON.stringify({type:'run',...metadata})+'\n');
  const results = Object.fromEntries(variants.map(variant=>[variant,{total:counts(),slices:{explicit:counts(),implicit:counts(),negative:counts()}}])) as Record<Variant,{total:Counts; slices:Record<EvalCase['slice'],Counts>}>;
  for (const scenario of cases) {
    for (const variant of variants) {
      const prompt = `${instructions}\n\n${JSON.stringify({request:scenario.prompt, reference:references[variant]})}`;
      const start = performance.now();
      const response = await answer(prompt).then(raw=>({raw,...grade(raw,scenario)}),
        (error:unknown)=>({status:'runner-error' as const,error:String(error)}));
      const elapsedMs = Math.round(performance.now()-start);
      await appendFile(tracePath,JSON.stringify({type:'attempt',case:scenario,variant,elapsedMs,...response})+'\n');
      for (const tally of [results[variant].total,results[variant].slices[scenario.slice]]) {
        tally.elapsedMs += elapsedMs;
        switch (response.status) {
          case 'pass': tally.pass++; break;
          case 'fail': tally.fail++; break;
          case 'invalid-response': tally.invalid++; break;
          case 'runner-error': tally.errors++; break;
        }
        if ('scope' in response && response.scope === 'missed') tally.missed++;
        if ('scope' in response && response.scope === 'over-applied') tally.overApplied++;
      }
    }
  }
  const passed = variants.every(v=>results[v].total.errors === 0) && results.skill.total.pass === cases.length;
  const summary = {...metadata,passed,results};
  await writeFile(join(output,'summary.json'),JSON.stringify(summary,null,2)+'\n');
  return {output,summary};
}

export async function scheduledSkillEval(ctx:StateContext, {repo,dir}: {repo:string; dir:string}, answer = plan, now = Date.now()) {
  const last = ctx.state.last;
  if (typeof last === 'number' && now - last < dayMs) return;

  const git = (args:string[]) => command('git',['-C',repo,...args]);
  const ref = 'refs/harness/skill-eval-head';
  await git(['fetch','--no-tags','--quiet','origin',`+HEAD:${ref}`]);
  const revision = await git(['rev-parse','--verify',`${ref}^{commit}`]);
  const {output,summary} = await runSkillEval({repo,ref:revision,dir},answer);
  const unavailable = variants.some(v=>summary.results[v].total.errors > 0);
  const outcome = unavailable ? 'runner-error' : summary.passed ? 'pass' : 'fail';
  ctx.report({track:'skill-eval',outcome,output,...summary});
  ctx.state.last = now;
  return {outcome,output};
}

if (import.meta.main) {
  const [ref='HEAD',caseId,...extra] = process.argv.slice(2);
  if (extra.length) throw Error('Usage: bun run eval:skill [revision] [case-id]');
  const root = resolve(import.meta.dir,'..');
  const repo = resolve(process.env.DALEUI_REPO ?? join(root,'../daleui'));
  const dir = join(resolve(process.env.DALEUI_STATE_DIR ?? join(root,'.harness')),'evals');
  const {output,summary} = await runSkillEval({repo,ref,dir,caseId});
  console.log(JSON.stringify({output,...summary},null,2));
  if (!summary.passed) process.exitCode = 1;
}
