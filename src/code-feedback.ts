import {MARK, REPO} from './review';
import {badges} from './review-badges';
import {command} from './runtime';

type Query = (args: string[]) => Promise<string>;
interface Comment {
  body: string; html_url: string; in_reply_to_id?: number;
  reactions: {'+1': number; '-1': number};
}
interface Feedback {key: string; title: string; url: string; up: number; down: number; status: 'unrated' | 'rated'}

const marker = new RegExp(`(?:^|\\n)<!-- ${MARK}([0-9a-f]{16}) -->\\s*$`);
const badgePattern = Object.values(badges).map(b => b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const heading = new RegExp(String.raw`^\*\*(?:\[[^\]\r\n]+\]|${badgePattern}) ([^\r\n]+)\*\*(?:\r?\n|$)`);
const selectComments = `.[] | select((.body // "") | contains("${MARK}")) | {body, html_url, reactions, in_reply_to_id} | @json`;

export async function listCodeFeedback(pr: number, query: Query = args => command('gh', args)): Promise<Feedback[]> {
  if (!Number.isSafeInteger(pr) || pr < 1) throw Error('PR 번호는 양의 정수여야 합니다.');
  const sets = await Promise.all(['pulls', 'issues'].map(kind =>
    query(['api', '--method', 'GET', '--paginate', `repos/${REPO}/${kind}/${pr}/comments?per_page=100`, '--jq', selectComments])));
  const findings: Feedback[] = [];
  for (const lines of sets) {
    for (const line of lines.split('\n')) {
      if (!line.trim()) continue;
      const comment: Comment = JSON.parse(line);
      const key = marker.exec(comment.body)?.[1];
      const title = heading.exec(comment.body)?.[1];
      if (comment.in_reply_to_id != null || !key || !title) continue;
      const {'+1': up, '-1': down} = comment.reactions;
      findings.push({key, title, url: comment.html_url, up, down, status: up === 0 && down === 0 ? 'unrated' : 'rated'});
    }
  }
  return findings;
}

if (import.meta.main) {
  const [pr, ...rest] = Bun.argv.slice(2);
  if (!pr || !/^[1-9]\d*$/.test(pr) || rest.length) throw Error('사용법: bun src/code-feedback.ts <PR 번호>');
  console.log(JSON.stringify(await listCodeFeedback(Number(pr)), null, 2));
}
