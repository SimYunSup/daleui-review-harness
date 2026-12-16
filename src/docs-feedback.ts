import {Database} from 'bun:sqlite';
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {referencesFor} from './docs-references';
import type {Reference} from './references/sources';

const usage = 'Usage: docs-feedback refs <topic> | list [unrated|up|down] | rejected | vote <id> <up|down> [reason]';
type Rating = 'unrated'|'up'|'down';
// Older evidence rows predate the component and source-kind fields.
type StoredReference = Pick<Reference,'title'|'url'|'note'> & Partial<Reference>;
interface Entry {
  id:string; repo:string; pr:number; head:string; file:string;
  original:string; rewrite:string; reason:string; rating:Rating; voteReason:string|null;
  references?:StoredReference[];
}

export function docsFeedback(stateDir:string, args:string[]):Entry[] {
  const [command,arg,value,...reason] = args;
  let rating:Rating|undefined;
  if (command === 'list' && args.length <= 2 && (arg === undefined || arg === 'unrated' || arg === 'up' || arg === 'down')) rating = arg;
  else if (command === 'rejected' && args.length === 1) rating = 'down';
  else if (!(command === 'vote' && arg && (value === 'up' || value === 'down'))) throw Error(usage);

  const reviews = join(stateDir,'docs','review.sqlite');
  if (!existsSync(reviews)) {
    if (command === 'vote') throw Error(`Unknown suggestion: ${arg}`);
    return [];
  }
  // Model and GitHub calls hold the review DB's writer lock. Keep votes independently writable.
  const path = join(stateDir,'docs','feedback.sqlite');
  const stored = existsSync(path);
  const db = command === 'vote' ? new Database(path,{create:true}) : stored ? new Database(path,{readonly:true}) : new Database(':memory:');
  try {
    db.exec('PRAGMA busy_timeout=5000');
    if (!stored || command === 'vote') db.exec("CREATE TABLE IF NOT EXISTS votes (id TEXT PRIMARY KEY, rating TEXT NOT NULL CHECK(rating IN ('up','down')), reason TEXT)");
    db.query('ATTACH DATABASE ? AS docs').run(reviews);
    // SQLite's single MAX selects all non-aggregate fields from that evidence row (the newest revision).
    // Historical free-form suggestions have no ID or attributable original/rewrite; leave them untouched.
    db.exec(`CREATE TEMP VIEW suggestions AS SELECT s.value->>'$.id' AS id, e.body->>'$.repo' AS repo,
      e.body->>'$.pr' AS pr, e.body->>'$.head' AS head, s.value->>'$.file' AS file,
      s.value->>'$.original' AS original, s.value->>'$.rewrite' AS rewrite, s.value->>'$.reason' AS reason,
      s.value->'$.references' AS citations, MAX(e.id) AS latest, s.key AS position
      FROM docs.evidence e, json_each(e.body,'$.suggestions') s
      WHERE json_type(s.value,'$.id')='text' GROUP BY s.value->>'$.id'`);
    if (command === 'vote') {
      const result = db.query(`INSERT INTO votes (id,rating,reason) SELECT id,?,? FROM suggestions WHERE id=?
        ON CONFLICT(id) DO UPDATE SET rating=excluded.rating,reason=excluded.reason`).run(value,reason.join(' ').trim() || null,arg);
      if (!result.changes) throw Error(`Unknown suggestion: ${arg}`);
    }
    const filter = command === 'vote' ? 'WHERE s.id=?' : rating ? "WHERE COALESCE(v.rating,'unrated')=?" : '';
    return db.query<Entry & {citations:string|null},string[]>(`SELECT s.id,repo,pr,head,file,original,rewrite,s.reason,citations,
      COALESCE(v.rating,'unrated') AS rating,v.reason AS voteReason FROM suggestions s LEFT JOIN votes v ON s.id=v.id
      ${filter} ORDER BY latest DESC,position`).all(...(command === 'vote' ? [arg] : rating ? [rating] : []))
      .map(({citations,...entry})=>citations ? {...entry,references:JSON.parse(citations)} : entry);
  } finally {db.close();}
}

if (import.meta.main) {
  try {
    const stateDir = resolve(process.env.DALEUI_STATE_DIR ?? join(import.meta.dir,'../.harness'));
    const args = process.argv.slice(2);
    const result = args[0]==='refs' && args.length>1 ? referencesFor('',args.slice(1).join(' ')) : docsFeedback(stateDir,args);
    console.log(JSON.stringify(result,null,2));
  } catch (error) {console.error(error instanceof Error ? error.message : String(error)); process.exitCode=1;}
}
