import {expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('installed skills work outside the checkout and never replace a local skill',()=>{
  const dir=mkdtempSync(join(tmpdir(),'daleui skills '));
  const run=(args:string[],input?:unknown)=>Bun.spawnSync([process.execPath,...args],{cwd:dir,
    stdin:input===undefined?'ignore':Buffer.from(JSON.stringify(input)),stdout:'pipe',stderr:'pipe'});
  const cli=(args:string[],input?:unknown)=>{
    const result=run(args,input);
    if(result.exitCode!==0)throw Error(result.stderr.toString());
    return result.stdout.toString();
  };
  const installer=join(import.meta.dir,'install-skills.ts');
  try {
    cli([installer,'.agents/skills']);
    const skills=join(dir,'.agents/skills');
    const names=readdirSync(skills).sort();
    expect(names).toEqual(['daleui-docs-review','daleui-reference','daleui-review']);
    for(const name of names){
      const doc=readFileSync(join(skills,name,'SKILL.md'),'utf8');
      const meta=Bun.YAML.parse(doc.split(/^---\s*$/m)[1]) as {name:string;description:string};
      expect(meta.name).toBe(name);
      expect(meta.description.length).toBeGreaterThan(0);
      expect(meta.description.length).toBeLessThanOrEqual(1024);
    }
    const review=join(skills,'daleui-docs-review/scripts/review.js');
    const request={file:'Switch.mdx',patch:'+상태를 확인하세요.'};
    expect(JSON.parse(cli([review,'prompt'],request)).prompt).toContain('TDS Switch');
    const suggestion={original:'상태를 확인하세요.',rewrite:'상태를 확인합니다.',reason:'종결형'};
    expect(JSON.parse(cli([review,'validate'],{...request,suggestions:[suggestion]})).suggestions[0]).toMatchObject(suggestion);
    const pkg=join(dir,'node_modules/daleui');
    mkdirSync(join(pkg,'skills/daleui'),{recursive:true});
    writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'daleui',version:'1.2.3'}));
    writeFileSync(join(pkg,'skills/daleui/components.md'),'## Switch\nchecked\n## Button\nloading');
    expect(JSON.parse(cli([join(skills,'daleui-review/scripts/contract.js'),pkg,'Switch']))).toMatchObject({version:'1.2.3',reference:'## Switch\nchecked'});
    cli([installer,'.claude/skills','daleui-reference']);
    const refs='.claude/skills/daleui-reference/scripts/refs.js';
    const mixed=JSON.parse(cli([refs,'선택/해제','Dialog','입력 오류','VStack']));
    expect(mixed).toEqual(expect.arrayContaining([
      expect.objectContaining({component:'Checkbox',title:'KRDS 체크박스'}),
      expect.objectContaining({component:'Dialog',title:'TDS Dialog'}),
      expect.objectContaining({component:'오류',title:'KRDS 오류'}),
      expect.objectContaining({component:'VStack',url:'https://www.daleui.com/docs/vstack'}),
    ]));
    const local='.claude/skills/daleui-reference/SKILL.md';
    writeFileSync(join(dir,local),'local');
    expect(run([installer,'.claude/skills']).exitCode).not.toBe(0);
    expect(readFileSync(join(dir,local),'utf8')).toBe('local');
    expect(readdirSync(join(dir,'.claude/skills'))).toEqual(['daleui-reference']);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
