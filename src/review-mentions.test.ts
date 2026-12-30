import {expect,test} from 'bun:test';
import {mentionPoller,reviewLane} from './review-mentions';

const code='DaleStudy/daleui',docs='DaleStudy/daleui.com';
const now=()=>Date.parse('2026-12-30T10:00:00Z');
const http=(status:number,body?:unknown,headers:string[]=[])=>(
  [`HTTP/2.0 ${status}`,...headers,'',body===undefined?'':JSON.stringify(body)].join('\r\n')
);
const login=http(200,{login:'whatever-thinking-ai'});
function comment(repo:string,id:number,pr=7) {
  return {id,html_url:`https://github.com/${repo}/pull/${pr}#issuecomment-${id}`,created_at:'2026-12-30T09:00:00Z',
    user:{login:'writer',type:'User'},body:'@whatever-thinking-ai 리뷰',author_association:'COLLABORATOR'};
}

test('independent ETags, bodyless 304s, coalesced requests and repeated mentions on one PR',async()=>{
  const wakes:string[]=[],calls:string[][]=[];
  const replies=[login,http(200,[comment(code,1)],['ETag: W/"code"']),http(200,[comment(docs,2)],['etag: "docs"']),
    http(304),http(304,undefined,['X-Poll-Interval: 67']),
    http(200,[comment(code,1),{...comment(code,3),body:'@whatever-thinking-ai 다시 리뷰해주세요!',author_association:'NONE'},comment(code,4)],['ETag: "new"']),
    http(200,[comment(docs,2),comment(docs,5,9)]),http(304),http(200,[comment(docs,5,9),comment(docs,6,9)])];
  const poll=mentionPoller((r,n)=>wakes.push(`${r}#${n}`),async args=>{calls.push(args);return replies.shift()!;},now,()=>{});
  expect(await poll()).toBe(5);
  expect(await poll()).toBe(67);
  expect(wakes).toEqual([]);
  expect(calls[3]).toContain('If-None-Match: W/"code"');
  expect(calls[4]).toContain('If-None-Match: "docs"');
  expect(await poll()).toBe(5);
  expect(await poll()).toBe(5);
  expect(calls[7]).toContain('If-None-Match: "new"');
  expect(calls[8]).not.toContain('-H');
  expect(wakes).toEqual([`${code}#7`,`${docs}#9`,`${docs}#9`]);
});

test('initial sweep race includes new requests, but excludes issues, bots, quotes, wrong repos and unauthorized docs commands',async()=>{
  const wakes:number[]=[];
  const base={...comment(docs,5),created_at:'2026-12-30T10:00:01Z'};
  const rows=[{...base,author_association:'NONE'},{...base,user:{login:'robot',type:'Bot'}},
    {...base,user:{login:'whatever-thinking-ai',type:'User'}},{...base,body:'> @whatever-thinking-ai 리뷰'},
    {...base,html_url:base.html_url.replace('/pull/','/issues/')},{...base,html_url:base.html_url.replace(docs,code)},
    {...base,html_url:base.html_url.replace('issuecomment','discussion_r')},{...base,body:'@whatever-thinking-ai 다시 리뷰'},
    {...comment(docs,6,8),created_at:base.created_at,author_association:'OWNER'}];
  const poll=mentionPoller((_,n)=>wakes.push(n),async ([path])=>path==='user'?login:http(200,path.includes(docs)?rows:[]),now,()=>{});
  expect(await poll()).toBe(5);
  expect(wakes).toEqual([8]);
});

test('shared rate reserve and Retry-After stop both feeds; exponential delay resets after recovery',async()=>{
  const calls:string[][]=[];
  const reset=`X-RateLimit-Reset: ${now()/1000+400}`;
  const replies=[login,http(200,[],['ETag: "a"']),http(200,[]),
    http(429,{},['Retry-After: 87']),http(403,{}),http(304,undefined,['x-ratelimit-remaining: 500',reset]),
    http(200,[comment(code,8)],['X-RateLimit-Remaining: 501']),http(200,[]),http(403,{}),
    http(403,{},['X-RateLimit-Remaining: 0','Retry-After: 312',reset])];
  const wakes:number[]=[];
  const poll=mentionPoller((_,pr)=>wakes.push(pr),async args=>{calls.push(args);return replies.shift()!;},now,()=>{});
  const delays=[];
  for(let i=0;i<7;i++) delays.push(await poll());
  expect(delays).toEqual([5,87,120,401,5,60,401]);
  expect(calls.filter(([path])=>path.includes(docs))).toHaveLength(2);
  expect(calls[6]).toContain('If-None-Match: "a"');
  expect(wakes).toEqual([7]);
});

test('wrong identity and invalid JSON cannot advance the watch cursor or enqueue historical work',async()=>{
  const calls:string[][]=[],wakes:number[]=[];
  const replies=[http(200,{login:'other'}),login,http(200,[],['ETag: "good"']),http(200,[]),
    'HTTP/2.0 200 OK\r\nETag: "bad"\r\n\r\n[',http(200,[comment(code,88)]),http(304)];
  const poll=mentionPoller((_,pr)=>wakes.push(pr),async args=>{calls.push(args);return replies.shift()!;},now,()=>{});
  expect(await poll()).toBe(60);
  expect(calls).toEqual([['user']]);
  expect(await poll()).toBe(5);
  expect(await poll()).toBe(60);
  expect(await poll()).toBe(5);
  expect(calls[5]).toContain('If-None-Match: "good"');
  expect(wakes).toEqual([7]);
});

test('a sweep and its requests serialize, including one follow-up during an active review and recovery after failure',async()=>{
  const events:(number|undefined)[]=[];
  const started=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
  const enqueue=reviewLane(async pr=>{
    events.push(pr);
    if (events.length===2) {started.resolve();await finish.promise;throw Error('lost connection');}
  });
  const sweep=enqueue(),first=enqueue(7),duplicate=enqueue(7);
  await started.promise;
  const second=enqueue(7),other=enqueue(8);
  expect(events).toEqual([undefined,7]);
  expect(duplicate).toBe(first);
  finish.resolve();
  await expect(first).rejects.toThrow('lost connection');
  await Promise.all([sweep,second,other]);
  expect(events).toEqual([undefined,7,7,8]);
});
