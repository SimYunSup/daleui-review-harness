import {expect, test} from 'bun:test';
import {listCodeFeedback} from './code-feedback';
import {badges} from './review-badges';

test('라인과 PR 대화의 지적마다 두 리액션을 따로 세고 다른 리액션만 있으면 미평가로 남긴다', async () => {
  const comment = (id: number, title: string, up: number, down: number) => ({
    body: `**[behavior] ${title}**\n\n근거\n\n<!-- daleui-harness:finding:${String(id).padStart(16, '0')} -->`,
    html_url:`https://example.test/pr#${id}`, reactions:{'+1':up, '-1':down, heart:1},
  });
  const inline = comment(1, '버튼 동작', 2, 1);
  const fallback = comment(2, '패키지 검사', 0, 1);
  const unrated = comment(3, '문서 링크', 0, 0);
  fallback.body = fallback.body.replace('[behavior]', badges.P1);
  unrated.body = unrated.body.replace('[behavior]', badges.P2);
  const rows = await listCodeFeedback(7, async args => {
    if (!args.includes('GET') || !args.includes('--paginate')) throw Error('expected paginated GET');
    if (args.includes('repos/DaleStudy/daleui/pulls/7/comments?per_page=100')) {
      return [inline, {...inline, in_reply_to_id:1}].map(c => JSON.stringify(c)).join('\n');
    }
    if (args.includes('repos/DaleStudy/daleui/issues/7/comments?per_page=100')) {
      return [fallback, {...fallback, body:`> ${fallback.body}`}, unrated].map(c => JSON.stringify(c)).join('\n');
    }
    throw Error('unexpected endpoint');
  });
  expect(rows).toEqual([
    {key:'0000000000000001', title:'버튼 동작', url:inline.html_url, up:2, down:1, status:'rated'},
    {key:'0000000000000002', title:'패키지 검사', url:fallback.html_url, up:0, down:1, status:'rated'},
    {key:'0000000000000003', title:'문서 링크', url:unrated.html_url, up:0, down:0, status:'unrated'},
  ]);
});
