// Reviewed summaries of individual pages, not quotations or versioned API contracts.
interface Source {
  kind:string;
  title:string;
  url:string;
  note:string;
}

export interface Reference extends Source {
  component:string;
}

export interface Topic {
  component:string;
  match:RegExp;
  references:Reference[];
}

function source(kind:string, title:string, url:string, note:string):Source {
  return {kind,title,url,note};
}

export function topic(component:string, match:RegExp, ...sources:Source[]):Topic {
  return {component,match,references:sources.map(s=>({component,...s}))};
}

export function dale(name:string, note:string, path=name.toLowerCase()) {
  return source('달레 UI 공개 문서','Dale UI '+name,'https://www.daleui.com/docs/'+path,note);
}

export function krds(name:string, id:string, note:string) {
  const section = id.includes('_') ? 'component' : 'global';
  return source('한국어 사용 지침','KRDS '+name,`https://www.krds.go.kr/html/site/${section}/${section}_${id}.html`,note);
}

export function tds(name:string, note:string, path=name.toLowerCase()) {
  return source('모바일 구현 예시','TDS '+name,'https://tossmini-docs.toss.im/tds-mobile/components/'+path,note);
}

export function react(name:string, note:string) {
  return source('React 내장 요소','React 한국어 '+name,'https://ko.react.dev/reference/react-dom/components/'+name,note);
}

export function mdn(name:string, path:string, note:string) {
  return source('웹 플랫폼','MDN 한국어 '+name,'https://developer.mozilla.org/ko/docs/Web/'+path,note);
}

export function apg(name:string, path:string, note:string) {
  return source('웹 접근성 패턴(영문)','W3C APG '+name,`https://www.w3.org/WAI/ARIA/apg/patterns/${path}/`,note);
}
