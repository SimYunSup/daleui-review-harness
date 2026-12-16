import {expect,test} from 'bun:test';
import {reviewDocs} from './docs-review';

test('한국어 참고 자료를 제한하고 기술 정보가 달라진 제안만 제외한다',async()=>{
  const original='`checked`를 3초 동안 [유지](/guide)해 보세요.';
  const rewrite='`checked`를 3초 동안 [유지](/guide)합니다.';
  const pair={original,rewrite,reason:'종결형을 맞춥니다.',sources:['TDS Switch']};
  const query=async(args:string[])=>{
    if(args[1]==='list')return JSON.stringify([{number:7,headRefOid:'a',author:{login:'editor'}}]);
    if(args[0]==='api')return JSON.stringify([[
      {filename:'Switch.mdx',patch:'+'+original},
      {filename:'examples.md',patch:'+```tsx\n+const label = \"버튼\";\n+```\n+> 인용\n+<Button>확인</Button>'}
    ]]);
    return 'a';
  };
  const reports:Record<string,unknown>[]=[];
  const prompts:string[]=[];
  await reviewDocs({state:{},report:r=>reports.push(r)},query,async prompt=>{
    prompts.push(prompt);
    return JSON.stringify([
      {...pair,sources:['TDS Button']},
      ...['defaultChecked','4초','/other'].map((value,i)=>({...pair,rewrite:rewrite.replace(['checked','3초','/guide'][i],value)})),
      pair
    ]);
  });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('React 한국어 input');
  expect(prompts[0]).not.toContain('TDS Button');
  expect(reports[0].suggestions).toEqual([expect.objectContaining({original,rewrite,references:[
    expect.objectContaining({title:'TDS Switch',url:'https://tossmini-docs.toss.im/tds-mobile/components/switch'})
  ]})]);
});

test('한 문서에서 뒤에 등장한 부품도 인용할 수 있지만 다른 부품의 출처를 옮기지 않는다',async()=>{
  const dialog = {original:'모달을 닫아 보세요.',rewrite:'모달을 닫습니다.',reason:'동작을 설명합니다.'};
  const patch = '+스위치와 체크박스, 라디오, 버튼을 비교합니다.\n+'+dialog.original+'\n+입력 오류를 확인합니다.';
  const reports:Record<string,unknown>[]=[];
  await reviewDocs({state:{},report:r=>reports.push(r)},async args=>{
    if(args[1]==='list')return JSON.stringify([{number:12,headRefOid:'a',author:{login:'editor'}}]);
    if(args[0]==='api')return JSON.stringify([[{filename:'guide.mdx',patch}]]);
    return 'a';
  },async prompt=>{
    expect(prompt).toContain('TDS Switch');
    expect(prompt).toContain('KRDS 오류');
    return JSON.stringify([
      {...dialog,sources:['TDS Switch']},
      {...dialog,sources:['KRDS 모달']},
    ]);
  });
  expect(reports[0].suggestions).toEqual([expect.objectContaining({...dialog,references:[
    expect.objectContaining({component:'Dialog',title:'KRDS 모달',url:'https://www.krds.go.kr/html/site/component/component_04_05.html'})
  ]})]);
});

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
  const pair={original:'사용해 보세요.',rewrite:'사용합니다.',reason:'문서 종결형을 맞춥니다.'};
  const edit=async()=>JSON.stringify([pair]);
  await reviewDocs(ctx,query,edit);
  await reviewDocs(ctx,query,edit);
  expect(reports).toEqual([{repo:'DaleStudy/daleui.com',pr:2,head:'b',suggestions:[{file:'button.mdx',id:expect.stringMatching(/^[a-f0-9]{24}$/),...pair}]}]);
  expect(calls.filter(a=>a[0]==='api').map(a=>a.at(-1))).toEqual(['repos/DaleStudy/daleui.com/pulls/2/files?per_page=100']);
});

test('only attributable changed pairs consume a head; reordering a later revision preserves their IDs',async()=>{
  const state={}, reports:Record<string,unknown>[]=[];
  const ctx={state,report:(r:Record<string,unknown>)=>reports.push(r)};
  let head='a';
  const query=async(args:string[])=>{
    if(args[1]==='list')return JSON.stringify([{number:3,headRefOid:head,author:{login:'editor'}}]);
    if(args[0]==='api')return JSON.stringify([[{filename:'guide.md',patch:'@@ -1,3 +1,3 @@\n-원래 문장\n+첫 문장\n 주변 문장\n+끝 문장'}]]);
    if(args[1]==='view')return head;
    throw Error('unexpected command');
  };
  const first={original:'첫 문장',rewrite:'첫째 문장',reason:'설명'},last={original:'끝 문장',rewrite:'마지막 문장',reason:'설명'};
  for(const bad of [{...first,original:'주변 문장'},{...first,original:'첫 문장\n끝 문장'},{...first,rewrite:first.original}]){
    await reviewDocs(ctx,query,async()=>JSON.stringify([first,bad]));
    expect(reports.at(-1)).toMatchObject({error:expect.any(String)});
    expect(reports.at(-1)).not.toHaveProperty('suggestions');
  }
  await reviewDocs(ctx,query,async()=>JSON.stringify([first,last,first]));
  const before=reports.at(-1)?.suggestions as {id:string}[];
  expect(before).toHaveLength(2);
  expect(before[0].id).not.toBe(before[1].id);
  head='b';
  await reviewDocs(ctx,query,async()=>JSON.stringify([last,{...first,reason:'새 설명'}]));
  expect(reports.at(-1)?.suggestions).toEqual([
    {id:before[1].id,file:'guide.md',...last},{id:before[0].id,file:'guide.md',...first,reason:'새 설명'}
  ]);
});
