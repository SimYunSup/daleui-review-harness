import {expect,test} from 'bun:test';
import {referencesFor} from './docs-references';

test('파일 부품을 먼저 제시하되 혼합 질문의 마지막 부품과 공통 근거도 남긴다',()=>{
  const refs = referencesFor('docs/TextArea.mdx','Toggle Switch 체크박스 RadioGroup 버튼 Dialog TextArea 입력 오류 제출');
  expect(refs[0].component).toBe('TextArea');
  expect(refs.map(r=>r.title)).toEqual(expect.arrayContaining([
    'W3C APG Button','TDS Switch','KRDS 체크박스','KRDS 라디오 버튼','TDS Button',
    'KRDS 모달','React 한국어 textarea','KRDS 오류','KRDS 입력폼',
  ]));
  // Titles are the keys used to validate model citations.
  expect(new Set(refs.map(r=>r.title)).size).toBe(refs.length);
  expect(new Set(refs.map(r=>r.url)).size).toBe(refs.length);
});

test('선택·해제 질문은 역할별 비교 자료와 초깃값 근거를 함께 제공한다',()=>{
  const refs = referencesFor('','선택과 해제');
  expect(refs).toEqual(expect.arrayContaining([
    expect.objectContaining({component:'Toggle',url:'https://www.w3.org/WAI/ARIA/apg/patterns/button/',note:expect.stringContaining('aria-pressed')}),
    expect.objectContaining({component:'Switch',title:'TDS Switch',note:expect.stringContaining('disabled')}),
    expect.objectContaining({component:'Checkbox',title:'KRDS 체크박스',note:expect.stringContaining('중간 상태')}),
    expect.objectContaining({component:'CheckboxGroup',url:'https://www.daleui.com/docs/checkboxgroup'}),
    expect.objectContaining({component:'RadioGroup',title:'KRDS 라디오 버튼',note:expect.stringContaining('이전 선택')}),
    expect.objectContaining({component:'Select',title:'KRDS 셀렉트'}),
    expect.objectContaining({title:'React 한국어 input',note:expect.stringContaining('defaultChecked')}),
  ]));
});

test('접근성·상태 용어와 비슷한 이름을 구분한다',()=>{
  const refs = referencesFor('','라디오 버튼 키보드 초점 aria-label 읽기 전용 비활성화');
  expect(refs.map(r=>r.title)).toEqual(expect.arrayContaining([
    'W3C APG Radio Group','Dale UI 접근성','MDN 한국어 aria-label','MDN 한국어 readonly','MDN 한국어 disabled',
  ]));
  expect(refs.map(r=>r.component)).not.toContain('Button');
  expect(referencesFor('CheckboxGroup.mdx','체크박스 초기 상태')[0].title).toBe('Dale UI CheckboxGroup');
  expect(referencesFor('','스크린 리더 aria-checked').map(r=>r.component)).toEqual(expect.arrayContaining(['Switch','Checkbox','RadioGroup']));
  expect(referencesFor('','아직 모르는 부품 Switchboard Radioactive')).toEqual([]);
});
