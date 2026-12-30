import {expect,test} from 'bun:test';
import {reviewDocs} from './docs-review';
import {trackThreads} from './docs-lifecycle';

function notifications() {
  const reactions = new Set<number>();
  const comments:string[]=[];
  function record(args:string[],input?:string) {
    if(args[2]!=='POST') return;
    const path=args[3];
    const reaction=/^repos\/DaleStudy\/daleui\.com\/issues\/comments\/(\d+)\/reactions$/.exec(path);
    if (reaction && JSON.parse(input!).content==='eyes') {
      reactions.add(Number(reaction[1]));
      return '';
    }
    if (/^repos\/DaleStudy\/daleui\.com\/issues\/\d+\/comments$/.test(path)) {
      comments.push(JSON.parse(input!).body);
      return String(500+comments.length);
    }
  }
  return {reactions,comments,record};
}

async function confirmFindings(prompt:string) {
  const {candidates}=JSON.parse(prompt.split('\n').at(-1)!);
  return JSON.stringify(candidates.map(({id}:{id:string})=>({id,verdict:'keep',objection:'원문도 검토',reason:'문맥상 수정이 필요합니다.'})));
}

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
  const events=notifications();
  let current=head, login=reviewer, loseReceipt=true, edits=0;
  const query=async(args:string[],input?:string)=>{
    const notice=events.record(args,input);
    if(notice!==undefined)return notice;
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
    if(args[1]==='graphql')return JSON.stringify([{data:{repository:{pullRequest:{reviewThreads:{nodes:[]}}}}}]);
    if(path.includes('/pulls/2/reviews'))return JSON.stringify([reviews]);
    if(path.includes('/pulls/2/files'))return JSON.stringify([[{filename:'guide.md',patch:'@@ -10 +10,2 @@\n 문맥\n+사용해 보세요.'}]]);
    throw Error('unexpected request');
  };
  const edit=async()=>{
    edits++;
    return JSON.stringify([{kind:'clarity',original:'사용해 보세요.',rewrite:'사용합니다.',reason:'설명 <img> @editor'}]);
  };
  // First scan stays read-only; its cached head must not suppress initial publication.
  const publish={...ctx,publish:true,critic:confirmFindings};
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

  expect(events.reactions.size).toBe(0);
  expect(events.comments).toEqual([]);
  comments.push({id:5,body:`@${reviewer} 리뷰`,author_association:'COLLABORATOR',user:{login:'editor',type:'User'}});
  current='different';
  await reviewDocs(publish,query,edit);
  expect(reviews).toHaveLength(1);
  expect([...events.reactions]).toEqual([5]);
  expect(events.comments).toEqual([]);
  current=head;
  await reviewDocs(publish,query,edit);
  await reviewDocs(publish,query,edit);
  expect(reviews).toHaveLength(2);
  expect(reviews[1].body).toContain('docs-review:inline:5');
  expect(reviews[1].comments[0]).toMatchObject({path:'guide.md',line:11,side:'RIGHT'});
  expect(events.comments).toHaveLength(1);
  expect(events.comments[0]).toContain('새 지적 1건');
  expect(events.comments[0]).toContain('/pull/2#issuecomment-5');
  expect(events.comments[0]).toContain('/pull/2#pullrequestreview-1');
  expect(edits).toBe(4);

  login='wrong-account';
  await expect(reviewDocs(publish,query,edit)).rejects.toThrow(reviewer);
  expect(reviews).toHaveLength(2);
});

test('새 커밋과 상태 유실 후에도 문서 자동 리뷰는 PR당 한 번이며 새 요청만 재검토한다',async()=>{
  const reviewer='whatever-thinking-ai';
  const reviews:{commit_id:string;body:string;user:{login:string}}[]=[];
  let head='code', requested=false, edits=0;
  const events=notifications();
  const query=async(args:string[],input?:string)=>{
    const notice=events.record(args,input);
    if(notice!==undefined)return notice;
    if(args[1]==='list')return JSON.stringify([{number:7,headRefOid:head,author:{login:'editor'}}]);
    if(args[1]==='view')return head;
    if(args[1]==='user')return reviewer;
    if(args.includes('POST')){
      reviews.push({...JSON.parse(input!),user:{login:reviewer}});
      return '1';
    }
    const path=args.at(-1)!;
    if(args[1]==='graphql')return JSON.stringify([{data:{repository:{pullRequest:{reviewThreads:{nodes:[]}}}}}]);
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
  expect(events.comments).toHaveLength(1);
  expect(events.comments[0]).toContain('새로 남길 지적이 없습니다.');
});

test('재리뷰는 해결된 논의와 답글을 파일별로 참고하고 기존 제안의 반복과 번복을 차단한다',async()=>{
  const reviewer='whatever-thinking-ai',file='guide.md';
  const past={id:'1',author:{login:reviewer},body:'**AI 문서 교정 제안**\n- 원문: 기존 문장&#46;\n- 제안: 바꾼 문장&#46;\n- 이유: 설명\n\n```suggestion\n적용한 문장.\n```'};
  const reply={id:'2',author:{login:'editor'},body:'공통 문구라 유지합니다.'};
  const thread={path:file,isResolved:true,isOutdated:true,root:{nodes:[past]},recent:{nodes:[past,reply]}};
  const page=(node:typeof thread)=>({data:{repository:{pullRequest:{reviewThreads:{nodes:[node]}}}}});
  const sent:{body:string;comments:{line:number;body:string}[]}[]=[];
  const reports:Record<string,unknown>[]=[];
  const ctx={state:{},publish:true,critic:confirmFindings,report:(r:Record<string,unknown>)=>reports.push(r)};
  let unavailable=true;
  const events=notifications();
  const query=async(args:string[],input?:string)=>{
    const notice=events.record(args,input);
    if(notice!==undefined)return notice;
    const path=args.at(-1)!;
    if(args[1]==='list')return JSON.stringify([{number:7,headRefOid:'b',author:{login:'editor'}}]);
    if(args[1]==='view')return 'b';
    if(args[1]==='user')return reviewer;
    if(args[1]==='graphql'){
      if(unavailable)throw Error('history unavailable');
      return JSON.stringify([page({...thread,path:'other.md',root:{nodes:[{...past,body:'다른 파일 논의'}]}}),page(thread)]);
    }
    if(args.includes('POST')){sent.push(JSON.parse(input!));return '1';}
    if(path.includes('/issues/'))return JSON.stringify([['용어를 통일합니다.',`@${reviewer}`].map((body,id)=>({
      body,id:id+1,user:{login:'editor',type:'User'},author_association:'MEMBER'
    }))]);
    if(path.includes('/reviews?'))return JSON.stringify([[{user:{login:'editor'},body:'검토 완료한 사안입니다.'}]]);
    if(path.includes('/files?'))return JSON.stringify([[{filename:file,patch:'@@ -0,0 +1,4 @@\n+기존 문장.\n+바꾼 문장.\n+새 문장.\n+적용한 문장.'}]]);
    throw Error('unexpected request');
  };
  const prompts:string[]=[];
  const edit=async(prompt:string)=>{
    prompts.push(prompt);
    return JSON.stringify(['기존 문장.','바꾼 문장.','새 문장.','적용한 문장.'].map(original=>({kind:'clarity',original,rewrite:'다듬은 문장.',reason:'설명'})));
  };
  await reviewDocs(ctx,query,edit);
  expect(reports[0].error).toContain('history unavailable');
  expect(prompts).toHaveLength(0);
  expect(sent).toHaveLength(0);
  unavailable=false;
  await reviewDocs(ctx,query,edit);
  await reviewDocs(ctx,query,edit);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(reply.body);
  expect(prompts[0]).toContain('"resolved":true');
  expect(prompts[0]).toContain('"outdated":true');
  expect(prompts[0]).toContain('검토 완료한 사안입니다.');
  expect(prompts[0]).toContain('용어를 통일합니다.');
  expect(prompts[0]).not.toContain('다른 파일 논의');
  expect(sent).toHaveLength(1);
  expect(sent[0].comments).toEqual([expect.objectContaining({line:3})]);
  expect(reports.at(-1)?.suggestions).toEqual([expect.objectContaining({original:'새 문장.'})]);
});

test('제외한 PR은 건너뛰고 6건을 넘는 오해 소지도 게시하며 온전한 일반 문장만 적용할 수 있다',async()=>{
  const sent:{body:string;comments:{body:string;path:string}[]}[]=[];
  const files=['a.md','b.mdx'].map(filename=>({filename,patch:'@@ -0,0 +1,4 @@\n+첫 문장입니다.\n+앞부분 그대로 두기\n+마크업입니다.\n+마지막입니다.'}));
  const query=async(args:string[],input?:string)=>{
    if(args[1]==='list')return JSON.stringify([{title:'[SKIP DOCS-REVIEW] 작업 중'},{labels:[{name:'skip-docs-review'}]},{}]
      .map((opts,i)=>({number:i+1,title:'문서',labels:[],author:{login:'editor'},headRefOid:'a',...opts})));
    if(args[1]==='user')return 'whatever-thinking-ai';
    if(args[1]==='view')return 'a';
    if(args.includes('POST')){sent.push(JSON.parse(input!));return '1';}
    if(args.at(-1)?.includes('/files?'))return JSON.stringify([files]);
    return '[[]]';
  };
  const reports:Record<string,unknown>[]=[];
  await reviewDocs({state:{},publish:true,critic:confirmFindings,report:r=>reports.push(r)},query,async()=>JSON.stringify([
    {original:'첫 문장입니다.',rewrite:'첫째 문장입니다.'},
    {original:'그대로 두기',rewrite:'그대로 둡니다.'},
    {original:'마크업입니다.',rewrite:'<수정>합니다.'},
    {original:'마지막입니다.',rewrite:'끝입니다.'},
  ].map(s=>({...s,kind:'clarity',reason:'설명'}))));
  expect(reports).toEqual([expect.objectContaining({pr:3,inline:8})]);
  expect(sent).toHaveLength(1);
  expect(sent[0].comments.map(c=>c.path)).toEqual(['a.md','a.md','a.md','a.md','b.mdx','b.mdx','b.mdx','b.mdx']);
  expect(sent[0].comments.every(c=>c.body.includes('alt="P2" src="https://img.shields.io/badge/P2-yellow?style=flat"'))).toBe(true);
  expect(sent[0].comments[0].body).toContain('```suggestion\n첫째 문장입니다.\n```');
  expect(sent[0].comments[1].body).not.toContain('```suggestion');
  expect(sent[0].comments[2].body).toContain('&#60;수정&#62;');
});

test('근거가 있는 오류만 P1에 남기고 문체는 P3 요약으로 묶어 재시작 후에도 중복 게시하지 않는다',async()=>{
  const reviewer='whatever-thinking-ai';
  const reviews:{body:string;comments:{body:string}[];user:{login:string}}[]=[];
  const patch='@@ -1,2 +1,4 @@\n-삭제한 설명입니다.\n 기본값은 `false`입니다.\n+기본값은 `true`입니다.\n+버튼을 누르세요.\n+상태를 봅니다.';
  const events=notifications();
  const query=async(args:string[],input?:string)=>{
    const notice=events.record(args,input);
    if(notice!==undefined)return notice;
    const path=args.at(-1)!;
    if(args[1]==='list')return JSON.stringify([{number:8,headRefOid:'a',author:{login:'editor'}}]);
    if(args[1]==='view')return 'a';
    if(args[1]==='user')return reviewer;
    if(args[1]==='graphql')return JSON.stringify([{data:{repository:{pullRequest:{reviewThreads:{nodes:[]}}}}}]);
    if(args.includes('POST')){reviews.push({...JSON.parse(input!),user:{login:reviewer}});return '1';}
    if(path.includes('/reviews?'))return JSON.stringify([reviews]);
    if(path.includes('/issues/'))return JSON.stringify([reviews.length?[{id:10,user:{login:'editor',type:'User'},author_association:'MEMBER',body:`@${reviewer}`}]:[]]);
    return JSON.stringify([[{filename:'a.md',patch}]]);
  };
  const fix={kind:'technical',original:'기본값은 `true`입니다.',rewrite:'기본값은 `false`입니다.',reason:'명세와 다릅니다.',evidence:'기본값은 `false`입니다.'};
  const styles=[{kind:'style',original:'버튼을 누르세요.',rewrite:'버튼을 누릅니다.',reason:'종결형 @user'},
    {original:'상태를 봅니다.',rewrite:'상태를 확인합니다.',reason:'어휘'}];
  const scan=()=>reviewDocs({state:{},publish:true,critic:confirmFindings,report:()=>{}},query,async()=>JSON.stringify(reviews.length ?
    styles.map(s=>({...s,kind:'clarity',rewrite:'새로운 문구입니다.'})) : [
      {...fix,evidence:'삭제한 설명입니다.'},{...fix,evidence:undefined},{...fix,rewrite:'기본값은 `other`입니다.'},
      {...fix,evidence:'없는 문장입니다.'},fix,...styles,
    ]));
  await scan();
  await scan();
  expect(reviews).toHaveLength(2);
  expect(reviews[0].comments).toHaveLength(1);
  expect(reviews[0].comments[0].body).toContain('alt="P1"');
  expect(reviews[0].comments[0].body).toContain('근거: 기본값은 &#96;false&#96;');
  expect(reviews[0].comments[0].body).not.toContain('other');
  expect(reviews[0].body).toContain('<summary><sub><sub><img alt="P3" src="https://img.shields.io/badge/P3-blue?style=flat"');
  expect(reviews[0].body).toContain('선택 사항 · 문체와 어휘 2건');
  expect(reviews[0].body).toContain('버튼을 누릅니다');
  expect(reviews[0].body).not.toContain('@user');
  expect(reviews[1].comments).toEqual([]);
  expect(reviews[1].body).toContain('게시할 교정 제안이 없습니다.');
});

test('버전별 구현과 대조한 후보도 반박 결과가 불완전하면 게시하지 않고 기각·강등 결과를 반영한다',async()=>{
  const file='src/content/docs/switch.mdx',commit='f'.repeat(40),path='src/components/Switch/Switch.tsx';
  const source='export function Switch({\n  checked = false,\n}) {}';
  const prompts:string[]=[],reports:Record<string,unknown>[]=[],sent:{comments:{body:string}[];body:string}[]=[];
  const query=async(args:string[],input?:string)=>{
    if(args[1]==='list')return JSON.stringify([{number:3,headRefOid:'a',author:{login:'writer'}}]);
    if(args[1]==='user')return 'whatever-thinking-ai';
    if(args[1]==='view')return 'a';
    if(args.includes('POST')){sent.push(JSON.parse(input!));return '1';}
    if(args.at(-1)?.includes('/files?'))return JSON.stringify([[{filename:file,patch:'@@ -0,0 +1,3 @@\n+기본으로 켜집니다.\n+첫 항목입니다.\n+상태를 봅니다.'}]]);
    return '[[]]';
  };
  const edits=[
    {kind:'technical',original:'기본으로 켜집니다.',rewrite:'기본으로 꺼집니다.',reason:'초깃값이 다릅니다.',evidence:'checked = false,'},
    {kind:'clarity',original:'첫 항목입니다.',rewrite:'첫 번째 항목입니다.',reason:'어순'},
    {kind:'clarity',original:'상태를 봅니다.',rewrite:'상태를 확인합니다.',reason:'표현'},
  ];
  let invalid=true;
  const ctx={state:{},publish:true,report:(r:Record<string,unknown>)=>reports.push(r),
    implementations:async()=>new Map([[file,{source,path,version:'1.5.0',commit,component:'Switch'}]])};
  const run=()=>reviewDocs(ctx,query,async prompt=>{
    prompts.push(prompt);
    if (prompt.includes('독립적으로 각 교정안')) {
      if (invalid) return '[]';
      const verified=JSON.parse(await confirmFindings(prompt));
      verified[1].verdict='drop';
      verified[2].verdict='style';
      return '```JSON\r\n'+JSON.stringify(verified.reverse())+'\r\n```';
    }
    return '  ```json\n'+JSON.stringify(edits)+'\n```\n';
  });
  await run();
  expect(sent).toHaveLength(0);
  expect(reports[0].error).toContain('반박');
  invalid=false;
  await run();
  expect(prompts).toHaveLength(4);
  expect(prompts.every(s=>s.includes('checked = false,'))).toBe(true);
  expect(sent[0].comments).toHaveLength(1);
  expect(sent[0].comments[0].body).toContain(`/blob/${commit}/${path}#L2`);
  expect(sent[0].comments[0].body).toContain('Resolve conversation');
  expect(sent[0].body).not.toContain('첫 번째');
  expect(sent[0].body).toContain('상태를 확인합니다');
  expect(reports.at(-1)).toMatchObject({checked:['Switch@1.5.0'],rejected:1,style:1});
});

test('단일 문서 PR만 다시 조회해 권한과 제외 조건을 확인하고 다른 PR의 이력을 유지한다',async()=>{
  const events=notifications(),writer={login:'editor',type:'User'};
  const pr={number:4,author:writer,headRefOid:'abcdefg',state:'OPEN',isDraft:false,title:'문서',labels:[] as {name:string}[]};
  const state={heads:{9:'unrelated'},docsDeliveries:{9:{request:11}}};
  const reports:Record<string,unknown>[]=[];
  let role='NONE',models=0,files=0;
  const query=async(args:string[],input?:string)=>{
    const notice=events.record(args,input);
    if(notice!==undefined)return notice;
    if(args[1]==='view' && args[2]==='4')return args.includes('--jq')?pr.headRefOid:JSON.stringify(pr);
    if(args[1]==='user')return 'whatever-thinking-ai';
    if(args[1]==='graphql')return JSON.stringify([{data:{repository:{pullRequest:{reviewThreads:{nodes:[]}}}}}]);
    if(args.includes('POST') && args.includes('repos/DaleStudy/daleui.com/pulls/4/reviews'))return '90';
    const path=args.at(-1)!;
    if(path.includes('/issues/4/comments'))return JSON.stringify([[{id:12,user:writer,author_association:role,body:'@whatever-thinking-ai 리뷰'}]]);
    if(path.includes('/pulls/4/reviews'))return '[[]]';
    if(path.includes('/pulls/4/files')){files++;return JSON.stringify([[{filename:'guide.md',patch:'+문장입니다.'}]]);}
    throw Error(`unexpected ${args.join(' ')}`);
  };
  const scan=()=>reviewDocs({state,publish:true,mentionedPr:4,report:r=>reports.push(r)},query,async()=>{models++;return '[]';});
  await scan();
  role='MEMBER';
  pr.isDraft=true;await scan();
  pr.isDraft=false;pr.title='[skip docs-review] 문서';await scan();
  pr.title='문서';pr.labels=[{name:'skip-docs-review'}];await scan();
  pr.labels=[];pr.state='MERGED';await scan();
  expect([files,models,events.reactions.size,events.comments.length]).toEqual([0,0,0,0]);
  pr.state='OPEN';await scan();await scan();
  expect(reports.map(r=>r.error).filter(Boolean)).toEqual([]);
  expect([files,models]).toEqual([1,1]);
  expect([...events.reactions]).toEqual([12]);
  expect(events.comments).toHaveLength(1);
  expect(events.comments[0]).toContain('review-complete:12');
  expect(state.heads[9]).toBe('unrelated');
  expect(state.docsDeliveries[9]).toEqual({request:11});
});

test('수동 요청에만 완료 댓글을 남기고 이후 스레드 추적은 첫 리뷰만 갱신한다',async()=>{
  const user={login:'whatever-thinking-ai'},writer={login:'writer',type:'User'};
  const reviews=[{id:1,user:writer,body:'<!-- daleui-harness:docs-review:inline:0 -->'},
    {id:2,node_id:'first',user,body:'과거 요약\n<!-- daleui-harness:docs-review:inline:0 -->'},
    {id:3,node_id:'second',user,body:'두 번째 요약\n<!-- daleui-harness:docs-review:inline:0 -->'}];
  const root={id:'c',author:user,body:'- 원문: 기존 문장\n- 제안: 교정 문장',url:'https://github.com/DaleStudy/daleui.com/pull/4#discussion_r42'};
  const thread={path:'guide.md',isResolved:false,isOutdated:false,root:{nodes:[root]},recent:{nodes:[root,{id:'r',author:writer,body:'확인 중입니다.'}]}};
  const delivery={request:0,checkedAt:0},state={docsDeliveries:{4:delivery}};
  let text='기존 문장',head='a',calls=0;
  const writes:string[]=[],errors:unknown[]=[];
  const events=notifications();
  const query=async(args:string[],input?:string)=>{
    const notice=events.record(args,input);
    if(notice!==undefined)return notice;
    if(args[1]==='list')return JSON.stringify([{number:4,headRefOid:head,author:writer}]);
    if(args[1]==='user')return user.login;
    if(args[1]==='view')return head;
    if(args[1]==='graphql' && input){
      const {pullRequestReviewId,body}=JSON.parse(input).variables.input;
      writes.push(pullRequestReviewId);
      const review=reviews.find(r=>r.node_id===pullRequestReviewId)!;
      review.body=body;
      return JSON.stringify({data:{updatePullRequestReview:{pullRequestReview:{id:pullRequestReviewId,body}}}});
    }
    if(args[1]==='graphql')return JSON.stringify([{data:{repository:{pullRequest:{reviewThreads:{nodes:[thread]}}}}}]);
    const path=args.at(-1)!;
    if(path.includes('/issues/'))return JSON.stringify([[{id:5,user:writer,author_association:'MEMBER',body:`@${user.login}`} ]]);
    if(path.includes('/reviews?'))return JSON.stringify([reviews]);
    return JSON.stringify([[{filename:'guide.md',patch:`@@ -0,0 +1 @@\n+${text}`}]]);
  };
  const scan=async()=>{
    delivery.checkedAt=0;
    await reviewDocs({state,publish:true,report:r=>{if(r.error)errors.push(r.error);}},query,async()=>{calls++;return '[]';});
    return reviews[1].body;
  };
  expect(await scan()).toContain('논의 중 1건');
  thread.recent.nodes[1].body='이 문장은 그대로 두겠습니다. 공통 안내입니다.';
  expect(await scan()).toContain('원문 유지 1건');
  thread.isResolved=true;
  expect(await scan()).toContain('해결 처리 1건');
  await scan();
  head='b';text='교정 문장';thread.isOutdated=true;
  expect(await scan()).toContain('수정 확인 1건');
  head='c';text='기존 문장';
  expect(await scan()).toContain('재발 1건');
  expect(reviews[1].body).toContain('docs-review:inline:5');
  expect(reviews[1].body).toContain('Resolve conversation');
  expect(errors).toEqual([]);
  expect(writes).toEqual(Array(5).fill('first'));
  expect(events.comments).toHaveLength(1);
  expect(events.comments[0]).toContain('/pull/4#pullrequestreview-2');
  expect(reviews[2].body).toContain('두 번째 요약');
  expect(calls).toBe(1);
});

test('추가 설명과 불일치 응답은 재리뷰를 소비하지 않고 원래 리뷰에만 다시 시도한다',async()=>{
  const user={login:'whatever-thinking-ai'};
  const prior={id:6405750846,node_id:'review-node',user,body:'이전 리뷰\n<!-- daleui-harness:docs-review:inline:0 -->'};
  const delivery={request:0,published:true};
  const reports:Record<string,unknown>[]=[];
  const ctx={state:{docsDeliveries:{279:delivery}},publish:true,report:(r:Record<string,unknown>)=>reports.push(r)};
  let output='```json\n[]\n```\n다른 내용', writes=0;
  const events=notifications();
  const query=async(args:string[],input?:string)=>{
    const notice=events.record(args,input);
    if(notice!==undefined)return notice;
    if(args[1]==='list')return JSON.stringify([{number:279,headRefOid:'head',author:{login:'writer'}}]);
    if(args[1]==='view')return 'head';
    if(args[1]==='user')return user.login;
    if(args[1]==='graphql' && input){
      const {body,pullRequestReviewId}=JSON.parse(input).variables.input;
      expect(pullRequestReviewId).toBe(prior.node_id);
      writes++;
      if(writes>1)prior.body=body;
      return JSON.stringify({data:{updatePullRequestReview:{pullRequestReview:{id:prior.node_id,body:prior.body}}}});
    }
    if(args[1]==='graphql')return JSON.stringify([{data:{repository:{pullRequest:{reviewThreads:{nodes:[]}}}}}]);
    const path=args.at(-1)!;
    if(path.includes('/issues/'))return JSON.stringify([[{id:8216048613,user:{login:'writer',type:'User'},author_association:'COLLABORATOR',body:`@${user.login} 리뷰`}]]);
    if(path.includes('/reviews?'))return JSON.stringify([[prior]]);
    if(path.includes('/files?'))return JSON.stringify([[{filename:'input.mdx',patch:'+실제 문서입니다.'}]]);
    throw Error('새 댓글을 작성하면 안 됩니다.');
  };
  const scan=()=>reviewDocs(ctx,query,async()=>output);
  await scan();
  expect(writes).toBe(0);
  expect(reports.at(-1)?.error).toContain('교정 input.mdx');
  output='```\n[]\n```';
  await scan();
  expect(delivery.request).toBe(0);
  expect(reports.at(-1)?.error).toContain('변경을 확인하지 못했습니다');
  expect(events.comments).toEqual([]);
  expect([...events.reactions]).toEqual([8216048613]);
  await scan();
  await scan();
  expect(delivery.request).toBe(8216048613);
  expect(prior.body).toContain('docs-review:inline:8216048613');
  expect(writes).toBe(2);
});

test('종합 리뷰가 저장된 뒤 완료 댓글만 실패하면 모델을 다시 호출하지 않고 복구한다',async()=>{
  const user={login:'whatever-thinking-ai',type:'User'};
  const writer={login:'writer',type:'User'};
  const prior={id:90,node_id:'node',user,body:'첫 리뷰\n<!-- daleui-harness:docs-review:inline:0 -->'};
  const comments=[
    {id:11,user:writer,author_association:'MEMBER',body:'@whatever-thinking-ai 리뷰'},
    {id:12,user:writer,author_association:'MEMBER',body:'@whatever-thinking-ai review'},
    {id:13,user:writer,author_association:'MEMBER',body:'<!-- daleui-harness:review-complete:12 -->'},
  ];
  const actions:string[]=[];
  let fail=true, scans=0;
  const query=async(args:string[],input?:string)=>{
    if(args[1]==='list')return JSON.stringify([{number:9,headRefOid:'abcdef123',author:writer}]);
    if(args[1]==='user')return user.login;
    if(args[1]==='view')return 'abcdef123';
    if(args[1]==='graphql' && input){
      prior.body=JSON.parse(input).variables.input.body;
      actions.push('summary');
      return JSON.stringify({data:{updatePullRequestReview:{pullRequestReview:{id:'node',body:prior.body}}}});
    }
    if(args[1]==='graphql')return JSON.stringify([{data:{repository:{pullRequest:{reviewThreads:{nodes:[]}}}}}]);
    if(args[2]==='POST'){
      if(args[3].endsWith('/reactions')){actions.push(`eyes:${args[3].split('/').at(-2)}`);return '';}
      if(args[3]!=='repos/DaleStudy/daleui.com/issues/9/comments')throw Error('unexpected review');
      if(fail){fail=false;throw Error('not posted');}
      comments.push({id:14,user,author_association:'NONE',body:JSON.parse(input!).body});
      actions.push('completion');
      throw Error('response lost');
    }
    const path=args.at(-1)!;
    if(path.includes('/issues/9/comments?'))return JSON.stringify([comments]);
    if(path.includes('/reviews?'))return JSON.stringify([[prior]]);
    if(path.includes('/files?'))return JSON.stringify([[{filename:'guide.md',patch:'+설명입니다.'}]]);
    throw Error('unexpected request');
  };
  const reports:Record<string,unknown>[]=[];
  const run=(state:Record<string,unknown>)=>reviewDocs({state,publish:true,report:r=>reports.push(r)},query,async()=>{
    scans++; actions.push('model'); return '[]';
  });
  const state={};
  await run(state);
  expect(reports.at(-1)?.error).toContain('not posted');
  await run(state);
  expect(reports.at(-1)?.error).toContain('response lost');
  await run({});
  await run(state);
  expect(scans).toBe(1);
  expect(actions).toEqual(['eyes:11','eyes:12','model','summary','completion']);
  expect(comments.at(-1)?.body).toContain('AI 재리뷰 완료');
  expect(comments.at(-1)?.body).toContain('`abcdef1`');
  expect(comments.at(-1)?.body).toContain('새로 남길 지적이 없습니다.');
  expect(comments.at(-1)?.body).toContain('/pull/9#pullrequestreview-90');
  expect(comments.at(-1)?.body).toContain('<!-- daleui-harness:review-complete:12 -->');
});

test('이전 코드로 밀린 스레드를 수정으로 간주하지 않고 사람이 다시 열면 표시한다',()=>{
  const t={id:'r',path:'guide.md',resolved:false,outdated:true,replied:false,body:'- 원문: 이전 표현\n- 제안: 새 표현'};
  expect(trackThreads([t],{},new Map()).states.r).toBe('원문 변경');
  expect(trackThreads([t],{r:'해결 처리'},new Map()).states.r).toBe('다시 열림');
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
    state:{docsDeliveries:{7:{head,request:0}}},publish:true,critic:confirmFindings,report:()=>{},
    cached:()=>[{repo,pr:7,head,published:true,suggestions:items.map((s,i)=>({...s,id:String(i),file,kind:'clarity' as const}))}],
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
