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

test('records documentation suggestions once per stable revision and skips drafts and bot PRs',async()=>{
  const state = {}, reports:Record<string,unknown>[] = [], calls:string[][] = [];
  const ctx={state,report:(r:Record<string,unknown>)=>reports.push(r)};
  const query=async(args:string[])=>{
    calls.push(args);
    if(args[1]==='list')return JSON.stringify([
      {number:1,headRefOid:'a',author:{login:'editor'},isDraft:true},
      {number:2,headRefOid:'b',author:{login:'SimYunSup'}},
      {number:3,headRefOid:'c',author:{login:'whatever-thinking-ai'}}
    ]);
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

test('backfills reviewed heads, deduplicates after a lost receipt, and reruns only on fresh collaborator tags',async()=>{
  const reviewer='whatever-thinking-ai', head='0123456789abcdef';
  const reports:Record<string,unknown>[]=[];
  const ctx={state:{guidance:'old',heads:{2:head}},report:(r:Record<string,unknown>)=>reports.push(r)};
  const reviews:{commit_id:string;event:string;body:string;user:{login:string};comments:{path:string;line:number;side:string;body:string}[]}[]=[];
  const comments:{id:number;body:string;author_association:string;user:{login:string;type:string}}[]=[];
  let current=head, login=reviewer, loseReceipt=true, edits=0;
  const query=async(args:string[],input?:string)=>{
    if(args[1]==='list')return JSON.stringify([{number:2,headRefOid:head,author:{login:'editor'}}]);
    if(args[1]==='view')return current;
    if(args[1]==='user')return login;
    if(args.includes('POST')){
      reviews.push({...JSON.parse(input!),user:{login:reviewer}});
      if(loseReceipt){loseReceipt=false;throw Error('response lost');}
      return '1';
    }
    const path=args.at(-1)!;
    if(path.includes('/issues/2/comments'))return JSON.stringify([comments]);
    if(path.includes('/pulls/2/reviews'))return JSON.stringify([reviews]);
    if(path.includes('/pulls/2/files'))return JSON.stringify([[{filename:'guide.md',patch:'@@ -10 +10,2 @@\n 문맥\n+사용해 보세요.'}]]);
    throw Error('unexpected request');
  };
  const edit=async()=>{
    edits++;
    return JSON.stringify([{original:'사용해 보세요.',rewrite:'사용합니다.',reason:'설명 <img> @editor'}]);
  };
  // First scan stays read-only; its cached head must not suppress initial publication.
  const publish={...ctx,publish:true};
  await reviewDocs(ctx,query,edit);
  await reviewDocs(publish,query,edit);
  expect(reports.at(-1)?.error).toContain('response lost');
  await reviewDocs(publish,query,edit);
  expect(reviews).toHaveLength(1);
  expect(edits).toBe(2);
  expect(reviews[0]).toMatchObject({commit_id:head,event:'COMMENT'});
  expect(reviews[0].body).not.toContain('사용합니다');
  expect(reviews[0].comments).toEqual([{path:'guide.md',line:11,side:'RIGHT',body:expect.stringContaining('사용합니다')}]);
  expect(reviews[0].comments[0].body).not.toMatch(/<img>|@editor/);

  comments.push(
    {id:1,body:`@${reviewer}`,author_association:'NONE',user:{login:'visitor',type:'User'}},
    {id:2,body:`@${reviewer}`,author_association:'MEMBER',user:{login:'a-bot',type:'Bot'}},
    {id:3,body:`> @${reviewer}`,author_association:'OWNER',user:{login:'owner',type:'User'}},
    {id:4,body:`@${reviewer}`,author_association:'MEMBER',user:{login:reviewer,type:'User'}},
  );
  await reviewDocs(publish,query,edit);
  expect(edits).toBe(2);

  comments.push({id:5,body:`@${reviewer} 리뷰`,author_association:'COLLABORATOR',user:{login:'editor',type:'User'}});
  current='different';
  await reviewDocs(publish,query,edit);
  expect(reviews).toHaveLength(1);
  current=head;
  await reviewDocs(publish,query,edit);
  await reviewDocs(publish,query,edit);
  expect(reviews).toHaveLength(2);
  expect(reviews[1].body).toContain('docs-review:inline:5');
  expect(reviews[1].comments[0]).toMatchObject({path:'guide.md',line:11,side:'RIGHT'});
  expect(edits).toBe(4);

  login='wrong-account';
  await expect(reviewDocs(publish,query,edit)).rejects.toThrow(reviewer);
  expect(reviews).toHaveLength(2);
});

test('새 커밋과 상태 유실 후에도 문서 자동 리뷰는 PR당 한 번이며 새 요청만 재검토한다',async()=>{
  const reviewer='whatever-thinking-ai';
  const reviews:{commit_id:string;body:string;user:{login:string}}[]=[];
  let head='code', requested=false, edits=0;
  const query=async(args:string[],input?:string)=>{
    if(args[1]==='list')return JSON.stringify([{number:7,headRefOid:head,author:{login:'editor'}}]);
    if(args[1]==='view')return head;
    if(args[1]==='user')return reviewer;
    if(args.includes('POST')){
      reviews.push({...JSON.parse(input!),user:{login:reviewer}});
      return '1';
    }
    const path=args.at(-1)!;
    if(path.includes('/reviews?'))return JSON.stringify([reviews]);
    if(path.includes('/comments?'))return JSON.stringify([requested ? [
      {id:9,body:`@${reviewer}`,author_association:'MEMBER',user:{login:'editor',type:'User'}}
    ] : []]);
    return JSON.stringify([[{filename:head==='code'?'app.ts':'guide.md',patch:'+문서 본문입니다.'}]]);
  };
  const scan=(state:Record<string,unknown>)=>reviewDocs({state,publish:true,report:()=>{}},query,async()=>{edits++;return '[]';});
  const state={};
  await scan(state);
  head='first';
  await scan(state);
  head='next';
  await scan(state);
  await scan({docsDeliveries:{7:{inlineHead:'first',request:0}}});
  await scan({});
  expect(edits).toBe(1);
  requested=true;
  await scan(state);
  head='last';
  await scan({});
  expect(edits).toBe(2);
  expect(reviews.map(r=>r.commit_id)).toEqual(['first','next']);
});

test('posts an empty-result review for Korean prose but not for code-only changes',async()=>{
  const sent:string[]=[];
  const query=async(args:string[],input?:string)=>{
    const path=args.at(-1)!;
    if(args[1]==='list')return JSON.stringify([1,2].map(number=>({number,headRefOid:'a',author:{login:'editor'}})));
    if(args[1]==='view')return 'a';
    if(args[1]==='user')return 'whatever-thinking-ai';
    if(args.includes('POST')){sent.push(JSON.parse(input!).body);return '1';}
    if(path.includes('/pulls/1/files'))return JSON.stringify([[{filename:'guide.md',patch:'+정상 문장입니다.'}]]);
    if(path.includes('/pulls/2/files'))return JSON.stringify([[{filename:'example.tsx',patch:'+코드'}]]);
    return '[[]]';
  };
  await reviewDocs({state:{},report:()=>{},publish:true},query,async()=>'[]');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('게시할 교정 제안이 없습니다.');
});

test('migrates the exact head legacy review to added-line ranges without guessing repeated text',async()=>{
  const repo='DaleStudy/daleui.com', file='guide.mdx', head='1234567', reviewer='whatever-thinking-ai';
  const patch=['@@ -9,2 +12,4 @@',' 문맥','-삭제','+중복 문장','+첫 줄','+다음 줄','@@ -20,0 +25,2 @@','+중복 문장','+끝 문장','\\ No newline at end of file'].join('\n');
  const items=[
    {original:'중복 문장',rewrite:'겹치는 문장',reason:'설명'},
    {original:'첫 줄\n다음 줄',rewrite:'첫째 줄\n둘째 줄',reason:'설명'},
    {original:'끝 문장',rewrite:'마지막 문장',reason:'설명'},
  ];
  const sent:{body:string;comments:unknown[]}[]=[];
  const ctx={
    state:{docsDeliveries:{7:{head,request:0}}},publish:true,report:()=>{},
    cached:()=>[{repo,pr:7,head,published:true,suggestions:items.map((s,i)=>({...s,id:String(i),file}))}],
  };
  const query=async(args:string[],input?:string)=>{
    const path=args.at(-1)!;
    if(args[1]==='list')return JSON.stringify([{number:7,headRefOid:head,author:{login:'editor'}}]);
    if(args[1]==='view')return head;
    if(args[1]==='user')return reviewer;
    if(args.includes('POST')){sent.push(JSON.parse(input!));return '1';}
    if(path.includes('/pulls/7/reviews'))return JSON.stringify([[{user:{login:reviewer},commit_id:head,body:'<!-- daleui-harness:docs-review:0 -->'}]]);
    if(path.includes('/pulls/7/files'))return JSON.stringify([[{filename:file,patch}]]);
    return '[[]]';
  };
  const edit=async()=>{throw Error('existing same-head evidence should be reused');};
  await reviewDocs(ctx,query,edit);
  await reviewDocs(ctx,query,edit);
  expect(sent).toHaveLength(1);
  expect(sent[0].comments).toEqual([
    {path:file,line:15,side:'RIGHT',start_line:14,start_side:'RIGHT',body:expect.stringContaining('둘째 줄')},
    {path:file,line:26,side:'RIGHT',body:expect.stringContaining('마지막 문장')},
  ]);
  expect(sent[0].body).toContain('교정안 1건은 게시하지 않았습니다');
  expect(sent[0].body).not.toContain('마지막 문장');
});
