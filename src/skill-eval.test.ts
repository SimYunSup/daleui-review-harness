import {expect,test} from 'bun:test';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {command,recent,withState} from './runtime';
import {runSkillEval,scheduledSkillEval} from './skill-eval';

test('skill evaluation pins references, separates failure modes, and preserves earlier traces',async()=>{
  const root=await mkdtemp(join(tmpdir(),'daleui-skill-eval-'));
  const skill=join(root,'skills','daleui','SKILL.md'), llms=join(root,'llms.txt');
  const git=(args:string[])=>command('git',['-C',root,...args]);
  try {
    await mkdir(join(root,'skills','daleui'),{recursive:true});
    await writeFile(skill,'tracked skill\n');
    await writeFile(llms,'tracked llms\n');
    await git(['init','-q']);
    await git(['add','llms.txt','skills/daleui/SKILL.md']);
    await git(['-c','user.name=Eval Test','-c','user.email=eval@example.test','-c','commit.gpgsign=false','commit','--no-verify','-qm','pin docs']);
    const ref=await git(['rev-parse','HEAD']);
    await writeFile(skill,'uncommitted skill');
    const opts={repo:root,ref,dir:join(root,'runs')};
    const inputs:{request:string; reference:string}[]=[];
    const call=async(prompt:string)=>{
      const input=JSON.parse(prompt.split('\n\n').at(-1)!);
      inputs.push(input);
      if (input.reference==='') return '{"component":null,"requirement":null}';
      if (input.reference==='tracked llms') return '{"component":"RadioGroup","requirement":"label","notes":"extra"}';
      return '{"component":"RadioGroup","requirement":"label"}';
    };
    const first=await runSkillEval({...opts,caseId:'explicit-radio-five'},call);
    expect(inputs.map(x=>x.reference)).toEqual(['','tracked llms','tracked skill']);
    expect(new Set(inputs.map(x=>x.request)).size).toBe(1);
    expect(first.summary).toMatchObject({revision:ref,passed:true,results:{none:{total:{missed:1,fail:1}},llms:{total:{invalid:1}},skill:{slices:{explicit:{pass:1}}}}});
    const trace=join(first.output,'trace.jsonl');
    const original=await readFile(trace,'utf8');
    expect(original.trim().split('\n').map(line=>JSON.parse(line)).at(-1)).toMatchObject({variant:'skill',raw:'{"component":"RadioGroup","requirement":"label"}',checks:{component:true,requirement:true}});

    const negative=await runSkillEval({...opts,caseId:'negative-other-library'},async prompt=>{
      const {reference}=JSON.parse(prompt.split('\n\n').at(-1)!);
      if(reference==='tracked llms') throw Error('provider unavailable');
      return JSON.stringify({component:reference ? 'RadioGroup' : null,requirement:null});
    });
    expect(negative.summary).toMatchObject({passed:false,results:{none:{total:{pass:1}},llms:{total:{errors:1}},skill:{slices:{negative:{fail:1,overApplied:1}}}}});
    expect(await readFile(join(negative.output,'trace.jsonl'),'utf8')).toContain('provider unavailable');
    expect(await readFile(trace,'utf8')).toBe(original);

    const wrongProp=await runSkillEval({...opts,caseId:'explicit-radio-five'},async()=>'{"component":"RadioGroup","requirement":"aria-label"}');
    expect(wrongProp.summary).toMatchObject({passed:false,results:{skill:{total:{fail:1,missed:0}}}});
    await expect(runSkillEval({...opts,caseId:'missing-case'},call)).rejects.toThrow('Unknown skill eval case');
  } finally {await rm(root,{recursive:true,force:true});}
});

test('scheduled eval runs once per 24 hours regardless of upstream changes or provider errors',async()=>{
  const repo=await mkdtemp(join(tmpdir(),'daleui-skill-schedule-'));
  const dir=join(repo,'evals');
  const git=(args:string[])=>command('git',['-C',repo,...args]);
  const commit=(message:string)=>git(['-c','user.name=Eval Test','-c','user.email=eval@example.test','-c','commit.gpgsign=false','commit','--no-verify','-qm',message]);
  const day=24*60*60_000;
  let unavailable=false;
  const answer=async()=>{
    if(unavailable) throw Error('provider unavailable');
    return '{"component":null,"requirement":null}';
  };
  const tick=(now:number)=>withState(dir,'review',ctx=>scheduledSkillEval(ctx,{repo,dir},answer,now));
  try {
    await git(['init','-q']);
    await mkdir(join(repo,'skills','daleui'),{recursive:true});
    await writeFile(join(repo,'llms.txt'),'llms');
    await writeFile(join(repo,'skills','daleui','SKILL.md'),'skill v1');
    await git(['add','llms.txt','skills/daleui/SKILL.md']);
    await commit('initial docs');
    await git(['remote','add','origin','.']);
    const first=await tick(0);
    expect(first?.outcome).toBe('fail');

    await writeFile(join(repo,'unrelated.txt'),'unrelated change');
    await git(['add','unrelated.txt']);
    await commit('unrelated change');
    expect(await tick(day-1)).toBeUndefined();
    expect(await tick(day)).toMatchObject({outcome:'fail'});

    await writeFile(join(repo,'skills','daleui','SKILL.md'),'skill v2');
    await git(['add','skills/daleui/SKILL.md']);
    await commit('update skill');
    unavailable=true;
    expect(await tick(2*day-1)).toBeUndefined();
    const interrupted=await tick(2*day);
    expect(interrupted?.outcome).toBe('runner-error');
    expect(await tick(3*day-1)).toBeUndefined();
    unavailable=false;
    expect(await tick(3*day)).toMatchObject({outcome:'fail'});

    const rows=recent(dir,'review');
    expect(rows.map(r=>r.body)).toMatchObject([
      {outcome:'fail'},
      {outcome:'runner-error', revision:await git(['rev-parse','HEAD']), output:interrupted?.output},
      {outcome:'fail'},
      {outcome:'fail', output:first?.output},
    ]);
  } finally {await rm(repo,{recursive:true,force:true});}
});
