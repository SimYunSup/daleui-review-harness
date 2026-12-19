import {expect, test} from 'bun:test';
import {implementationFor} from './docs-implementation';

const head = 'a'.repeat(40), commit = 'b'.repeat(40), tag = 'c'.repeat(40);
const docs = 'repos/DaleStudy/daleui.com', lib = 'repos/DaleStudy/daleui';
const file = 'src/content/docs/radiogroup.mdx', sourcePath = 'src/components/RadioGroup/RadioGroup.tsx';
const integrity = 'sha512-release';

function fixture({spec = '^1.4.0', lock = true, resolution = 'daleui@1.5.0', annotated = false, contract = true,
  gitHead = commit, digest = integrity, version = '1.5.0', size = 120, truncated = false} = {}) {
  const entry = (path:string) => ({path,mode:'100644',type:'blob',size:path === sourcePath ? size : 200});
  const target = {type:'commit',sha:commit};
  const responses:Record<string,unknown> = {
    [`${docs}/git/trees/${head}`]:{truncated:false,tree:(lock ? ['package.json','bun.lock'] : ['package.json']).map(entry)},
    [`${docs}/contents/package.json?ref=${head}`]:{dependencies:{daleui:spec}},
    [`${docs}/contents/bun.lock?ref=${head}`]:`{
      "workspaces": {"": {"dependencies": {"daleui": ${JSON.stringify(spec)}}}},
      "packages": {"daleui": [${JSON.stringify(resolution)}, "", {}, "${integrity}"],},
    }`,
    [`${lib}/git/ref/tags/v1.5.0`]:{ref:'refs/tags/v1.5.0',object:annotated ? {type:'tag',sha:tag} : target},
    [`${lib}/git/tags/${tag}`]:{sha:tag,tag:'v1.5.0',object:target},
    [`${lib}/git/trees/${commit}?recursive=1`]:{truncated,tree:['package.json',sourcePath,'src/components/shared/HelperText.tsx',
      ...(contract ? ['skills/daleui/components.md'] : [])].map(entry)},
    [`${lib}/contents/package.json?ref=${commit}`]:{name:'daleui',version},
    [`${lib}/contents/skills/daleui/components.md?ref=${commit}`]:'## RadioGroup\nA group.\n## RadioGroupItem\nAn item.',
    [`${lib}/contents/${sourcePath}?ref=${commit}`]:'export const RadioGroup = () => null;',
  };
  const query = async ([verb,path]:string[]) => {
    if (verb !== 'api' || !Object.hasOwn(responses,path)) throw Error(`Unexpected GitHub request: ${path}`);
    const data = responses[path];
    return typeof data === 'string' ? data : JSON.stringify(data);
  };
  const request = async (url:string) => {
    if (url !== 'https://registry.npmjs.org/daleui/1.5.0') throw Error(`Unexpected registry request: ${url}`);
    return Response.json({name:'daleui',version:'1.5.0',gitHead,dist:{integrity:digest}});
  };
  return (ref = head) => implementationFor(query,ref,[file,'src/content/docs/helpertext.mdx','src/content/docs/../button.mdx'],request);
}

test('uses the locked patch and matching contract section, ignoring unrelated or non-component files',async ()=>{
  const result = await fixture()();
  expect([...result]).toEqual([[file,{version:'1.5.0',commit,component:'RadioGroup',path:sourcePath,
    source:'export const RadioGroup = () => null;',contract:'## RadioGroup\nA group.'}]]);
});

test('accepts an exact manifest without a lock and peels an annotated release without a generated contract',async ()=>{
  const result = await fixture({spec:'1.5.0',lock:false,annotated:true,contract:false})();
  expect(result.get(file)?.commit).toBe(commit);
  expect(result.get(file)?.contract).toBeUndefined();
});

test('never falls back from an invalid lock, stale resolution, floating manifest or mutable PR head',async ()=>{
  await expect(fixture()('main')).rejects.toThrow('immutable');
  await expect(fixture({lock:false})()).rejects.toThrow('exact daleui');
  await expect(fixture({spec:'1.5.0',resolution:'daleui@1.5.0?ref=main'})()).rejects.toThrow('exact daleui');
  await expect(fixture({spec:'^2.0.0'})()).rejects.toThrow('exact daleui');
});

test('rejects moved tags, different npm artifacts and mismatched release manifests',async ()=>{
  await expect(fixture({gitHead:head})()).rejects.toThrow('npm release mismatch');
  await expect(fixture({digest:'sha512-other'})()).rejects.toThrow('npm release mismatch');
  await expect(fixture({version:'1.5.1'})()).rejects.toThrow('Expected daleui@1.5.0');
});

test('does not report incomplete evidence as a verified implementation',async ()=>{
  await expect(fixture({truncated:true})()).rejects.toThrow('Incomplete');
  await expect(fixture({size:1_000_000})()).rejects.toThrow('oversized');
  await expect(implementationFor(async ()=>{ throw Error('gh exited 1: HTTP 403'); },head,[file])).rejects.toThrow('HTTP 403');
});
