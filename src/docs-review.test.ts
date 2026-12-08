import {expect,test} from 'bun:test';
import {reviewDocs} from './docs-review';

test('records only other authors’ documentation suggestions, once per stable revision',async()=>{
  const state = {}, reports:Record<string,unknown>[] = [], calls:string[][] = [];
  const ctx={state,report:(r:Record<string,unknown>)=>reports.push(r)};
  const query=async(args:string[])=>{
    calls.push(args);
    if(args[1]==='list')return JSON.stringify([{number:1,headRefOid:'a',author:{login:'SimYunSup'}},{number:2,headRefOid:'b',author:{login:'other'}}]);
    if(args[0]==='api')return JSON.stringify([[{filename:'button.mdx',patch:'+사용해 보세요.'},{filename:'button.tsx',patch:'+제외'}]]);
    if(args[1]==='view')return 'b';
    throw Error('unexpected GitHub mutation');
  };
  const edit=async()=> '사용합니다.';
  await reviewDocs(ctx,query,edit);
  await reviewDocs(ctx,query,edit);
  expect(reports).toEqual([{repo:'DaleStudy/daleui.com',pr:2,head:'b',suggestions:[{file:'button.mdx',text:'사용합니다.'}]}]);
  expect(calls.filter(a=>a[0]==='api').map(a=>a.at(-1))).toEqual(['repos/DaleStudy/daleui.com/pulls/2/files?per_page=100']);
});
