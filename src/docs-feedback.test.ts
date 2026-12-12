import {expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {docsFeedback} from './docs-feedback';
import {recent,withState} from './runtime';

test('ratings are per pair, updateable during review, and never inferred from legacy or missing feedback',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'daleui-docs-feedback-')),docs=join(dir,'docs');
  const cli=(...args:string[])=>docsFeedback(dir,args);
  const meta={repo:'DaleStudy/daleui.com',pr:2,head:'a'};
  const legacy={...meta,suggestions:[{file:'old.md',text:'자유 형식 결과'}]};
  const a={id:'a',file:'guide.md',original:'사용해 보세요.',rewrite:'사용합니다.',reason:'문서체'},
    b={...a,id:'b',original:'시작해 보세요.',rewrite:'시작합니다.',references:[{title:'TDS Button',url:'https://tossmini-docs.toss.im/tds-mobile/components/button',note:'동작 설명'}]};
  try {
    expect(cli('list')).toEqual([]);
    await withState(docs,'review',async({report})=>{report(legacy);report({...meta,suggestions:[a,b]});});
    expect(cli('list','unrated').map(r=>r.id)).toEqual(['a','b']);
    expect(cli('rejected')).toEqual([]);
    await withState(docs,'review',async({report})=>{
      report({...meta,head:'b',suggestions:[{...a,reason:'새 근거'}]});
      expect(cli('vote','a','down','원문이 더 자연스러움')[0]).toMatchObject({head:'a',rating:'down'});
    });
    expect(cli('rejected')).toEqual([{...meta,...a,head:'b',reason:'새 근거',rating:'down',voteReason:'원문이 더 자연스러움'}]);
    expect(cli('list','unrated').map(r=>r.id)).toEqual(['b']);
    expect(cli('list','unrated')[0].references).toEqual(b.references);
    cli('vote','a','up');
    expect(cli('list','up')).toEqual([{...meta,...a,head:'b',reason:'새 근거',rating:'up',voteReason:null}]);
    expect(cli('rejected')).toEqual([]);
    expect(()=>cli('vote','unknown','down')).toThrow('Unknown suggestion');
    expect(()=>cli('vote','b','maybe')).toThrow('Usage:');
    expect(cli('list','unrated').map(r=>r.id)).toEqual(['b']);
    expect(recent(docs,'review').at(-1)?.body).toEqual(legacy);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
