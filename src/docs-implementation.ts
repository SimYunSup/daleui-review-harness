import {componentReference, referencePath} from './contract';

export interface Implementation {
  version:string;
  commit:string;
  component:string;
  path:string;
  source:string;
  contract?:string;
}

type Query = (args:string[], input?:string) => Promise<string>;
type Request = (url:string, options:RequestInit) => Promise<Response>;
type Entry = {path:string; type:string; mode:string; size:number};
const docs = 'repos/DaleStudy/daleui.com';
const library = 'repos/DaleStudy/daleui';
const sha = /^[0-9a-f]{40}$/;
const release = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

async function tree(query:Query, repo:string, commit:string, recursive = false):Promise<Entry[]> {
  const result = JSON.parse(await query(['api',`${repo}/git/trees/${commit}${recursive ? '?recursive=1' : ''}`]));
  if (result.truncated !== false || !Array.isArray(result.tree)) throw Error(`Incomplete ${repo} tree at ${commit}`);
  return result.tree;
}

async function contents(query:Query, repo:string, commit:string, entry:Entry|undefined, limit:number) {
  if (!entry || entry.type !== 'blob' || !/^100(644|755)$/.test(entry.mode) || !(entry.size > 0 && entry.size <= limit))
    throw Error(`Missing, non-regular or oversized ${entry?.path ?? 'package.json'} at ${commit}`);
  const text = await query(['api',`${repo}/contents/${entry.path}?ref=${commit}`,'-H','Accept: application/vnd.github.raw+json']);
  if (!text.trim() || Buffer.byteLength(text) > limit) throw Error(`Invalid ${entry.path} at ${commit}`);
  return text;
}

async function docsVersion(query:Query, head:string) {
  const root = await tree(query,docs,head);
  const lock = root.find(e=>e.path === 'bun.lock');
  const [manifest,locked] = await Promise.all([
    contents(query,docs,head,root.find(e=>e.path === 'package.json'),128_000),
    lock && contents(query,docs,head,lock,1_000_000),
  ]);
  const pkg = JSON.parse(manifest);
  const spec = pkg.dependencies?.daleui;
  if (typeof spec !== 'string' || root.some(e=>e.path === 'bun.lockb')) throw Error(`Cannot resolve daleui at ${head}`);
  // Only an absent lock permits an exact manifest pin. Never guess from a range or a broken lock.
  let version = spec;
  let integrity:string|undefined;
  if (locked !== undefined) {
    const data = Bun.JSONC.parse(locked) as {
      packages?:{daleui?:unknown};
      workspaces?:{''?:{dependencies?:{daleui?:unknown}}};
      patchedDependencies?:Record<string,unknown>;
    };
    const entry = data.packages?.daleui;
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !entry[0].startsWith('daleui@') || entry[1] !== '' ||
        data.workspaces?.['']?.dependencies?.daleui !== spec || data.patchedDependencies?.[entry[0]] ||
        typeof entry[3] !== 'string' || !entry[3].startsWith('sha512-'))
      throw Error(`Invalid or unsupported daleui resolution in bun.lock at ${head}`);
    version = entry[0].slice('daleui@'.length);
    integrity = entry[3];
  }
  if (!release.test(version) || !Bun.semver.satisfies(version,spec) || pkg.patchedDependencies?.[`daleui@${version}`])
    throw Error(`Cannot verify an exact daleui version at ${head}`);
  return {version,integrity};
}

async function releaseCommit(query:Query, version:string):Promise<string> {
  const tag = `v${version}`;
  const ref = JSON.parse(await query(['api',`${library}/git/ref/tags/${tag}`]));
  if (ref.ref !== `refs/tags/${tag}`) throw Error(`Unexpected daleui ref for ${tag}`);
  let target = ref.object;
  if (target?.type === 'tag' && sha.test(target.sha)) {
    const annotated = JSON.parse(await query(['api',`${library}/git/tags/${target.sha}`]));
    if (annotated.sha !== target.sha || annotated.tag !== tag) throw Error(`Unexpected daleui tag for ${tag}`);
    target = annotated.object;
  }
  if (target?.type !== 'commit' || typeof target.sha !== 'string' || !sha.test(target.sha))
    throw Error(`Cannot pin daleui ${tag} to a commit`);
  return target.sha;
}

export async function implementationFor(query:Query, head:string, files:string[], request:Request = fetch):Promise<Map<string,Implementation>> {
  const result = new Map<string,Implementation>();
  const requested = new Set(files.filter(file=>/^src\/content\/docs\/[a-z][a-z0-9]*\.mdx$/.test(file)));
  if (!requested.size) return result;
  if (!sha.test(head)) throw Error('Expected an immutable daleui.com head SHA');
  const {version,integrity} = await docsVersion(query,head);
  // Tags can move. Match both the published commit and the artifact selected by Bun.
  const [commit,response] = await Promise.all([
    releaseCommit(query,version),
    request(`https://registry.npmjs.org/daleui/${version}`,{redirect:'error',signal:AbortSignal.timeout(10_000)}),
  ]);
  if (!response.ok) throw Error(`Cannot verify daleui@${version} on npm: HTTP ${response.status}`);
  const published = await response.json() as {name:string; version:string; gitHead:string; dist?:{integrity:string}};
  if (published.name !== 'daleui' || published.version !== version || published.gitHead !== commit ||
      (integrity && published.dist?.integrity !== integrity)) throw Error(`npm release mismatch for daleui@${version} at ${commit}`);
  const entries = await tree(query,library,commit,true);
  const matches = new Map<string,{component:string; entry:Entry}>();
  for (const entry of entries) {
    const component = /^src\/components\/([A-Z][A-Za-z0-9]*)\/\1\.tsx$/.exec(entry.path)?.[1];
    if (!component) continue;
    const file = `src/content/docs/${component.toLowerCase()}.mdx`;
    if (!requested.has(file)) continue;
    if (matches.has(file)) throw Error(`Ambiguous daleui implementation for ${file}`);
    matches.set(file,{component,entry});
  }
  if (!matches.size) return result;
  const pkg = JSON.parse(await contents(query,library,commit,entries.find(e=>e.path === 'package.json'),128_000));
  if (pkg.name !== 'daleui' || pkg.version !== version) throw Error(`Expected daleui@${version} at ${commit}`);
  const reference = entries.find(e=>e.path === referencePath);
  const markdown = reference && await contents(query,library,commit,reference,512_000);
  for (const [file,{component,entry}] of matches) {
    const source = await contents(query,library,commit,entry,32_000);
    const contract = markdown && componentReference(markdown,component);
    result.set(file,{version,commit,component,path:entry.path,source,...(contract && contract.length <= 16_000 ? {contract} : {})});
  }
  return result;
}
