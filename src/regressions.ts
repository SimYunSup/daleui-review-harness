import {existsSync,readFileSync,readdirSync,lstatSync} from 'node:fs';
import {join} from 'node:path';

/** Maintainers promote a reviewed exploration case by tracking cases/<component>/<case>.test.tsx in the harness repository. Never import that source on the host. */
export interface Regression {component:string; id:string; source:string}
export function regressions(dir:string): Regression[] {
  if(!existsSync(dir))return [];
  const cases:Regression[]=[];
  for(const component of readdirSync(dir).sort()){
    if(!/^[A-Z][A-Za-z0-9]*$/.test(component) || !lstatSync(join(dir,component)).isDirectory())continue;
    for(const file of readdirSync(join(dir,component)).sort()){
      const path=join(dir,component,file);
      if(!/^[\w.-]+\.test\.tsx?$/.test(file) || !lstatSync(path).isFile())continue;
      cases.push({component,id:`${component}/${file}`,source:readFileSync(path,'utf8')});
    }
  }
  return cases;
}
