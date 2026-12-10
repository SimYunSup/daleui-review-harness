import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import ts from 'typescript';

// The identified component set is distinct from the canvas linked by Button.stories.tsx.
const FILE = 'mQ2ETYC6LXGOwVETov3CgO';
const SET = '4356:7145';
const PROJECT = '675790d317ba346348aa3490';
const REPO = 'DaleStudy/daleui';
const DIR = 'src/components/Button';
const SOURCE = `${DIR}/Button.tsx`, STORY = `${DIR}/Button.stories.tsx`, TEMPLATE = `${DIR}/Button.figma.ts`;
const SHA = /^[a-f0-9]{40}$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;
const mappedReactProps = ['tone','variant','size','fullWidth','disabled','loading'];
const designOnly = ['state'];
type Command = (args: string[]) => Promise<string>;

export interface ButtonDesignRecord {
  packageVersion: string; releaseCommit: string; versionId: string; pngSha256: string; approvedBy: string | null;
}

/** Only an operator configures this record and PNG, outside the reviewed checkout. The operator attests the export's origin;
 * the harness verifies the bytes, not the operator's Figma identity. Omit approvedBy for an authenticated but unapproved export. */
export function loadButtonDesignRecord(path: string | undefined): ButtonDesignRecord | undefined {
  if (!path) return undefined;
  const r = JSON.parse(readFileSync(path, 'utf8'));
  if (r?.source !== 'authenticated-figma-export' || r.fileKey !== FILE || r.nodeId !== SET ||
      typeof r.versionId !== 'string' || !/^[\w.-]+$/.test(r.versionId) || typeof r.releaseCommit !== 'string' || !SHA.test(r.releaseCommit) ||
      typeof r.packageVersion !== 'string' || !VERSION.test(r.packageVersion) || typeof r.png !== 'string' || !r.png ||
      typeof r.pngSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(r.pngSha256) ||
      (r.approvedBy !== undefined && (typeof r.approvedBy !== 'string' || !r.approvedBy.trim()))) {
    throw new Error('Invalid operator Button design record (identity, version, export or approval)');
  }
  const png = readFileSync(resolve(dirname(path), r.png));
  if (!png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) || createHash('sha256').update(png).digest('hex') !== r.pngSha256) {
    throw new Error('Button design PNG does not match operator record');
  }
  return {packageVersion:r.packageVersion, releaseCommit:r.releaseCommit, versionId:r.versionId, pngSha256:r.pngSha256, approvedBy:r.approvedBy ?? null};
}

function figmaNode(url: string | undefined) {
  if (!url) return null;
  try {
    const u = new URL(url);
    const fileKey = /^\/(?:design|file)\/([\w-]+)(?:\/|$)/.exec(u.pathname)?.[1];
    const nodeId = u.searchParams.get('node-id')?.replace('-', ':');
    return u.origin === 'https://www.figma.com' && fileKey && nodeId && /^\d+:\d+$/.test(nodeId) ? {fileKey, nodeId} : null;
  } catch { return null; }
}

async function storybook(gh: Command, head: string) {
  // A build-specific URL from the exact commit's successful Publish status is stronger than a guessed commit alias.
  const candidate = {status:'candidate-unverified', commit:head, url:`https://${head.slice(0,7)}--${PROJECT}.chromatic.com/`};
  let data;
  try { data = JSON.parse(await gh(['api', `repos/${REPO}/commits/${head}/status`])); }
  catch { return candidate; } // Forks, unavailable status API, private or not-yet-published builds.
  if (data?.sha !== head || !Array.isArray(data.statuses)) return candidate;
  const publish = data.statuses.find((s: {context?: string} | null) => s?.context === 'Storybook Publish');
  if (publish?.state !== 'success' || typeof publish.target_url !== 'string' ||
      !new RegExp(`^https://${PROJECT}-[a-z0-9]+\\.chromatic\\.com/?$`).test(publish.target_url)) return candidate;
  return {status:'published-at-commit', commit:head, url:publish.target_url as string};
}

async function releaseTag(git: Command, version: string | undefined, head: string) {
  if (!version || !VERSION.test(version)) return {status:'unknown'};
  const name = `v${version}`, ref = `refs/tags/${name}`;
  let refs: string;
  try { refs = await git(['ls-remote', 'origin', ref, `${ref}^{}`]); } catch { return {name, status:'unknown'}; }
  const tags = new Map(refs.split('\n').map(line => { const [sha, tag] = line.trim().split(/\s+/); return [tag, sha] as const; }));
  const commit = tags.get(`${ref}^{}`) ?? tags.get(ref);
  return commit ? {name, commit, status:commit === head ? 'at-reviewed-commit' : 'different-commit'} : {name, status:'absent'};
}

// Observe the current Code Connect example convention without importing or running the PR's template.
function buttonPropBindings(template: string) {
  const source = ts.createSourceFile(TEMPLATE, template, ts.ScriptTarget.Latest);
  for (const statement of source.statements) {
    if (!ts.isExportAssignment(statement) || statement.isExportEquals || !ts.isObjectLiteralExpression(statement.expression)) continue;
    const matches = statement.expression.properties.filter(prop =>
      prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) && prop.name.text === 'example');
    const prop = matches[0];
    if (matches.length === 1 && prop && ts.isPropertyAssignment(prop) &&
        !statement.expression.properties.some(p => ts.isSpreadAssignment(p) || p.name && ts.isComputedPropertyName(p.name))) {
      const example = prop.initializer;
      if (!ts.isTaggedTemplateExpression(example) || !member(example.tag, 'figma', 'code')) break;
      const observed = new Set<string>();
      let unresolvedInterpolations = 0;
      if (ts.isTemplateExpression(example.template)) {
        for (const {expression} of example.template.templateSpans) {
          if (ts.isCallExpression(expression) && member(expression.expression, 'react', 'renderProp')) {
            const name = expression.arguments[0];
            if (name && ts.isStringLiteralLike(name)) {
              observed.add(name.text);
              continue;
            }
          }
          unresolvedInterpolations++;
        }
      }
      return {
        status: unresolvedInterpolations ? 'partially-observed' : 'observed',
        observed: [...observed],
        notObserved: mappedReactProps.filter(prop => !observed.has(prop)),
        designOnlyObserved: designOnly.filter(prop => observed.has(prop)),
        outsidePilot: [...observed].filter(prop => !mappedReactProps.includes(prop) && !designOnly.includes(prop)),
        unresolvedInterpolations,
      };
    }
  }
  return {status:'example-unrecognized'};
}

function member(node: ts.Node, object: string, name: string) {
  return ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) &&
    node.expression.text === object && node.name.text === name;
}

export async function buttonEvidence(git: Command, gh: Command, head: string, packageVersion: string | undefined, design?: ButtonDesignRecord) {
  const [tree, build, tag] = await Promise.all([
    git(['ls-tree', head, '--', SOURCE, STORY, TEMPLATE]), storybook(gh, head), releaseTag(git, packageVersion, head),
  ]);
  const blobs = new Map([...tree.matchAll(/^100(?:644|755) blob ([0-9a-f]+)\t([^\r\n]+)$/gm)].map(m => [m[2], m[1]]));
  const file = (path: string) => blobs.has(path) ? {path, blob:blobs.get(path)!, url:`https://github.com/${REPO}/blob/${head}/${path}`} : null;
  const text = (path: string) => blobs.has(path) ? git(['show', `${head}:${path}`]) : Promise.resolve('');
  const [template, story] = await Promise.all([text(TEMPLATE), text(STORY)]);
  const target = figmaNode(/^\/\/\s*url=(\S+)/m.exec(template)?.[1]);
  const storyDesign = figmaNode(/\bdesign\s*:\s*\{\s*type\s*:\s*["']figma["']\s*,\s*url\s*:\s*["']([^"']+)["']/.exec(story)?.[1]);
  const snapshot = !design ? {status:'absent'} : {
    status:design.approvedBy ? 'operator-approved' : 'authenticated-unapproved', ...design,
    appliesTo: design.packageVersion !== packageVersion ? 'different-version' : design.releaseCommit !== head ? 'same-version-different-commit' : 'exact-revision',
    url:`https://www.figma.com/design/${FILE}/?node-id=${SET.replace(':','-')}&version-id=${encodeURIComponent(design.versionId)}`,
  };
  return {
    component:'Button', commit:head, packageVersion:packageVersion ?? null, releaseTag:tag,
    source:file(SOURCE), story:{source:file(STORY), designLinkTarget:storyDesign}, storybook:build,
    mapping:{domain:'mapping', template:file(TEMPLATE), target, expectedComponentSet:{fileKey:FILE,nodeId:SET},
      pilotExpectation:{mappedReactProps, designOnly},
      bindings:blobs.has(TEMPLATE) ? buttonPropBindings(template) : {status:'no-template-at-revision'},
      status: !blobs.has(TEMPLATE) ? 'no-template-at-revision' : target?.fileKey === FILE && target.nodeId === SET ? 'template-target-matches' : 'template-target-unconfirmed'},
    visual:{domain:'visual', status:'not-compared', snapshot},
    decision:{domain:'needs-human', reason:'A design export, Code Connect source and a published Storybook do not establish visual parity.'},
  };
}
