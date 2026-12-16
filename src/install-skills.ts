import {copyFile, mkdir, mkdtemp, rename, rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join, resolve} from 'node:path';

const skills = [
  ['daleui-review','contract','contract'],
  ['daleui-docs-review','docs-review','review'],
  ['daleui-reference','docs-references','refs'],
] as const;

async function install([dir,...names]:string[]) {
  const selected = skills.filter(([name])=>!names.length || names.includes(name));
  if (!dir || dir.startsWith('-') || names.some(n=>!selected.some(([name])=>n===name)))
    throw Error(`Usage: bun run skills:install <skills-directory> [${skills.map(([name])=>name).join('|')}]`);
  const target = resolve(dir);
  for (const [name] of selected) {
    const path = join(target,name);
    if (existsSync(path)) throw Error(`이미 설치된 폴더를 덮어쓰지 않습니다: ${path}`);
  }
  await mkdir(target,{recursive:true});
  const stage = await mkdtemp(join(target,'.daleui-'));
  try {
    for (const [name,entry,script] of selected) {
      const dest = join(stage,name);
      await mkdir(join(dest,'scripts'),{recursive:true});
      await copyFile(join(import.meta.dir,'../skills',name,'SKILL.md'),join(dest,'SKILL.md'));
      const result = await Bun.build({
        entrypoints:[join(import.meta.dir,entry+'.ts')],target:'bun',
        outdir:join(dest,'scripts'),naming:`${script}.js`,
      });
      if (!result.success) throw new AggregateError(result.logs,`빌드 실패: ${name}`);
    }
    for (const [name] of selected) {
      const dest = join(target,name);
      await rename(join(stage,name),dest);
      console.log(dest);
    }
  } finally {await rm(stage,{recursive:true,force:true});}
}

try {await install(process.argv.slice(2));}
catch (error) {console.error(error instanceof Error ? error.message : String(error));process.exitCode=1;}
