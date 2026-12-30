export type Gh = (args: string[], input?: string) => Promise<string>;
export const reviewer = 'whatever-thinking-ai';
export type Repo = 'DaleStudy/daleui' | 'DaleStudy/daleui.com';
export const codeCommand = new RegExp(String.raw`^@${reviewer}(?:\s+(?:다시\s*)?(?:리뷰|재검토|review)(?:해\s*주세요|해줘)?)?[.!]?\s*$`, 'i');
export const docsCommand = /^@whatever-thinking-ai(?:[ \t]+(?:리뷰|review))?$/i;

export function isRequest(repo:Repo,user:{login:string;type:string}|null,body:string|null,role?:string) {
  if (user?.type!=='User' || !user.login || user.login.toLowerCase()===reviewer || !body) return false;
  if (repo==='DaleStudy/daleui') return codeCommand.test(body.trim());
  return (role==='OWNER' || role==='MEMBER' || role==='COLLABORATOR') && docsCommand.test(body.trim());
}

export async function openPulls<TPull extends {number:number}>(gh:Gh,repo:Repo,fields:string,mentionedPr?:number):Promise<TPull[]> {
  if (mentionedPr===undefined)
    return JSON.parse(await gh(['pr','list','--repo',repo,'--state','open','--limit','200','--json',fields]));
  const pr:TPull & {state:string}=JSON.parse(await gh(['pr','view',String(mentionedPr),'--repo',repo,'--json',`${fields},state`]));
  return pr.number===mentionedPr && pr.state==='OPEN' ? [pr] : [];
}
type Scope = 'checked' | 'partial' | 'failed' | 'empty';
export interface Rerun {request:number; head:string; count:number; scope:Scope}
export interface SummaryRef {kind:'review'|'conversation'; id:number}

// A second POST for the same actor, comment and reaction returns the existing reaction.
export async function acknowledge(gh:Gh, repo:Repo, request:number) {
  await gh(['api','--method','POST',`repos/${repo}/issues/comments/${request}/reactions`,'--input','-','--silent'],
    JSON.stringify({content:'eyes'}));
}

export async function acceptRequests(gh:Gh,repo:Repo,pr:number,requests:number[],answered:number,
  report:(record:Record<string,unknown>)=>void) {
  for (const request of requests) {
    if (request<=answered) continue;
    try {
      await acknowledge(gh,repo,request);
    } catch (error) {
      // A missing reaction permission must not prevent the review or its completion message.
      report({repo,pr,request,kind:'reaction-error',error:String(error)});
    }
  }
}

export async function updateReview(gh:Gh,nodeId:string,body:string) {
  const mutation=`mutation($input:UpdatePullRequestReviewInput!) {
    updatePullRequestReview(input:$input) { pullRequestReview { id body } }
  }`;
  const result=JSON.parse(await gh(['api','graphql','--input','-'],JSON.stringify({
    query:mutation,variables:{input:{pullRequestReviewId:nodeId,body}},
  })));
  const updated=result.data?.updatePullRequestReview?.pullRequestReview;
  if (result.errors?.length || updated?.id!==nodeId || updated.body!==body)
    throw Error('GitHub에서 종합 리뷰의 변경을 확인하지 못했습니다.');
}

// The summary is the durable outbox. A restart between the two writes must not rerun the model.
export function rerunMarker(result:Rerun) {
  return `<!-- daleui-harness:rerun:${result.request}:${result.head.slice(0,7)}:${result.count}:${result.scope} -->`;
}

export function pendingRerun(body:string,receipt:number):Rerun|undefined {
  const match=/^<!-- daleui-harness:rerun:(\d+):([a-z0-9]{1,7}):(\d+):(checked|partial|failed|empty) -->$/m.exec(body);
  if (!match || Number(match[1])!==receipt || receipt<=0) return;
  return {request:receipt,head:match[2],count:Number(match[3]),scope:match[4] as Scope};
}

export function completedRequest(login:string|undefined,body:string|null) {
  if (login?.toLowerCase()!==reviewer) return;
  const match=/(?:^|\n)<!-- daleui-harness:review-complete:(\d+) -->\s*$/.exec(body ?? '');
  if (match) return Number(match[1]);
}

export async function postCompletion(gh:Gh,repo:Repo,pr:number,summary:SummaryRef,result:Rerun) {
  if (!Number.isSafeInteger(summary.id) || summary.id<=0) throw Error('종합 리뷰 링크를 확인하지 못했습니다.');
  const {request,head,count,scope}=result;
  const link=`https://github.com/${repo}/pull/${pr}`;
  const anchor=summary.kind==='review' ? 'pullrequestreview' : 'issuecomment';
  const note={checked:'',partial:'일부 항목은 확인하지 못했습니다.',failed:'실패한 검사가 있습니다.',empty:'이번 변경에는 검토할 대상이 없습니다.'};
  const outcome=count ? `새 지적 ${count}건을 남겼습니다.` : '새로 남길 지적이 없습니다.';
  const body=[
    `**AI 재리뷰 완료** · \`${head.slice(0,7)}\``,
    [scope==='empty' ? '' : outcome,note[scope]].filter(Boolean).join(' '),
    `[요청 댓글](${link}#issuecomment-${request}) · [종합 리뷰](${link}#${anchor}-${summary.id})`,
    `<!-- daleui-harness:review-complete:${request} -->`,
  ].join('\n\n');
  const id=Number(await gh(['api','--method','POST',`repos/${repo}/issues/${pr}/comments`,'--input','-','--jq','.id'],JSON.stringify({body})));
  if (!Number.isSafeInteger(id) || id<=0) throw Error('GitHub에서 재리뷰 완료 댓글을 확인하지 못했습니다.');
  return id;
}
