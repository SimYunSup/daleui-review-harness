import {isRequest,reviewer,type Repo} from './review-delivery';

// Full sweeps and targeted reviews share one SQLite writer per repository. A new
// request during a running review must be checked again after that review commits.
export function reviewLane(run:(pr?:number)=>Promise<unknown>) {
  const waiting=new Map<number|undefined,Promise<void>>();
  let tail=Promise.resolve();
  return (pr?:number)=>{
    const queued=waiting.get(pr);
    if (queued) return queued;
    const next=tail.then(async()=>{
      waiting.delete(pr);
      await run(pr);
    });
    waiting.set(pr,next);
    tail=next.catch(()=>{}); // The caller receives the failure, not the next review.
    return next;
  };
}

async function github(args:string[]) {
  // gh exits 1 on HTTP 304. Keep stdout for conditional responses and rate headers.
  const child=Bun.spawn(['gh','api','--include',...args],{
    stdin:'ignore',stdout:'pipe',stderr:'ignore',timeout:20_000,killSignal:'SIGKILL',
  });
  const [raw,exit]=await Promise.all([new Response(child.stdout).text(),child.exited]);
  if (exit!==0 && !/^HTTP\/\S+ (304|4\d\d|5\d\d)\b/.test(raw)) throw Error(`gh exited ${exit}`);
  return raw;
}

type Comment={id:number;html_url:string;created_at:string;body:string|null;user:{login:string;type:string}|null;author_association:string};
type Feed={etag?:string;commands:Set<number>;validated:boolean};

export function mentionPoller(wake:(repo:Repo,pr:number)=>void, read=github, now=Date.now, log=console.log) {
  const feeds=new Map<Repo,Feed>();
  const started=Math.floor(now()/1000)*1000;
  let authenticated=false, failures=0;
  return async function poll() {
    let delay=5;
    async function get(path:string,etag?:string) {
      const raw=await read(etag ? [path,'-H',`If-None-Match: ${etag}`] : [path]);
      const [head,body]=raw.split(/\r?\n\r?\n/,2);
      const status=Number(/^HTTP\/\S+ (\d+)/.exec(head)?.[1]);
      const headers=new Headers();
      for (const line of head.split(/\r?\n/).slice(1)) {
        const colon=line.indexOf(':');
        if (colon>0) headers.set(line.slice(0,colon),line.slice(colon+1).trim());
      }
      delay=Math.max(delay,Number(headers.get('x-poll-interval'))||0,Number(headers.get('retry-after'))||0);
      const remaining=headers.get('x-ratelimit-remaining');
      if (remaining!==null && Number(remaining)<=500) {
        const reset=Number(headers.get('x-ratelimit-reset'));
        delay=Math.max(delay,reset-Math.floor(now()/1000)+1);
        throw Error(`REST reserve: ${remaining} remaining`);
      }
      if (status!==200 && status!==304) throw Error(`HTTP ${status}`);
      return {status,body,etag:headers.get('etag')??undefined};
    }
    try {
      if (!authenticated) {
        const {body}=await get('user');
        if (JSON.parse(body).login?.toLowerCase()!==reviewer) throw Error(`expected ${reviewer}`);
        authenticated=true;
      }
      for (const repo of ['DaleStudy/daleui','DaleStudy/daleui.com'] as const) {
        const prev=feeds.get(repo);
        const response=await get(`repos/${repo}/issues/comments?sort=created&direction=desc&per_page=20`,prev?.etag);
        if (response.status===304) {
          if (prev && !prev.validated) {
            log(`mentions: ${repo} HTTP 304`);
            prev.validated=true;
          }
          continue;
        }
        const commands=new Set<number>(), pending=new Set<number>();
        const prefix=`https://github.com/${repo}/pull/`;
        for (const c of JSON.parse(response.body) as Comment[]) {
          if (!Number.isSafeInteger(c.id) || !c.html_url.startsWith(prefix) || !isRequest(repo,c.user,c.body,c.author_association)) continue;
          const [number,anchor]=c.html_url.slice(prefix.length).split('#');
          const pr=Number(number);
          if (!Number.isSafeInteger(pr) || pr<=0 || anchor!==`issuecomment-${c.id}`) continue;
          commands.add(c.id);
          // The startup sweep covers historical requests. Include comments arriving while it runs.
          if (prev ? !prev.commands.has(c.id) : Date.parse(c.created_at)>=started) pending.add(pr);
        }
        if (!prev) log(`mentions: ${repo} HTTP 200, ETag ${response.etag?'enabled':'unavailable'}`);
        for (const pr of pending) wake(repo,pr);
        feeds.set(repo,{commands,etag:response.etag,validated:prev?.validated??false});
      }
      failures=0;
      return delay;
    } catch (error) {
      // A shared API limit applies to both feeds. Do not advance a failed page's ETag.
      delay=Math.max(delay,Math.min(900,60*2**failures));
      failures=Math.min(4,failures+1);
      log(`mentions: ${error instanceof SyntaxError?'invalid response':String(error)}; retry in ${delay}s`);
      return delay;
    }
  };
}
