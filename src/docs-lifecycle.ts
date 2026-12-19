export interface DocsThread {
  id:string;
  path:string;
  body:string;
  resolved:boolean;
  outdated:boolean;
  replied:boolean;
  declined?:boolean;
  url?:string;
}

type Status = '미해결'|'논의 중'|'원문 유지'|'해결 처리'|'수정 확인'|'원문 변경'|'재발'|'다시 열림';
export type ThreadStates = Record<string,Status>;
export const statusStart = '<!-- daleui-harness:docs-status -->';
const statusEnd = '<!-- /daleui-harness:docs-status -->';

// Compare the actual proposed replacement, not just a moved line or a missing model finding.
export function trackThreads(threads:DocsThread[],previous:ThreadStates,prose:Map<string,string>) {
  const states:ThreadStates = {};
  const groups = new Map<Status,string[]>();
  for (const t of threads) {
    const before = previous[t.id];
    const text = prose.get(t.path);
    const originals = [...t.body.matchAll(/^- 원문: (.+)$/gm)].map(m=>m[1]);
    const fixes = [...t.body.matchAll(/^- 제안: (.+)$/gm)].map(m=>m[1]);
    for (const m of t.body.matchAll(/^```suggestion\r?\n([^\r\n]+)\r?\n```$/gm)) fixes.push(literal(m[1]));
    const present = text && originals.some(o=>text.includes(o));
    const applied = text && originals.length && fixes.length===originals.length && !present && fixes.every(f=>text.includes(f));
    let status:Status;
    if (applied) status='수정 확인';
    else if (present && (before==='수정 확인' || before==='재발')) status='재발';
    else if (t.resolved) status='해결 처리';
    else if (t.declined) status='원문 유지';
    else if (before==='해결 처리' || before==='다시 열림') status='다시 열림';
    else if (t.outdated && !present) status='원문 변경';
    else status=t.replied?'논의 중':'미해결';
    states[t.id]=status;
    let links=groups.get(status);
    if (!links) groups.set(status,links=[]);
    links.push(t.url && /^https:\/\/github\.com\/DaleStudy\/daleui\.com\/pull\/\d+#discussion_r\d+$/i.test(t.url) ? `[${links.length+1}](${t.url})` : '');
  }
  const rows = [...groups].map(([status,links])=>`- ${status} ${links.length}건 ${links.filter(Boolean).slice(0,10).join(' · ')}`.trimEnd());
  return {states,block:[statusStart,'#### 리뷰 스레드',...(rows.length ? rows : ['- 이전 지적 없음']),statusEnd].join('\n')};
}

export function withStatus(body:string,block:string) {
  const start=body.indexOf(statusStart), end=body.indexOf(statusEnd,start);
  if (start<0 || end<0) throw Error('문서 종합 리뷰의 상태 구역을 찾을 수 없습니다.');
  return body.slice(0,start)+block+body.slice(end+statusEnd.length);
}

// Render user/model text as literal prose, never mentions, links or raw HTML.
export function literal(text:string) {
  return text.replace(/[\s\u0000-\u001f\u007f]+/g,' ').trim()
    .replace(/[!-\/:-@[-`{-~]/g,c=>`&#${c.charCodeAt(0)};`);
}
