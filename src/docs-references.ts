import {button, components, skeleton} from './references/components';
import {accessibility, fields, inputState, passwordInput, shared, textInput} from './references/forms';
import {layout} from './references/layout';
import {checkbox, radio, selection, switchControl, toggle} from './references/selection';
import type {Reference, Topic} from './references/sources';

const parts = [...selection,...fields,...components,...layout];
const topics = [...parts,...shared];

// Keep file matches first. A component can match multiple terms but contributes its pages once.
function topicsFor(file:string, text:string) {
  const found = new Set<Topic>();
  if (file) for (const topic of topics) if (topic.match.test(file)) found.add(topic);
  for (const topic of topics) if (topic.match.test(text)) found.add(topic);

  const mentions = (pattern:RegExp)=>pattern.test(text) || pattern.test(file);
  if (mentions(/선택(?:\s*(?:[/·↔,]|과|또는|및|을))?\s*(?:해제|취소)|체크\s*해제|^(?:선택|해제|선택됨|selected)$|\buncheck(?:ed)?\b/i)) {
    for (const topic of selection) found.add(topic);
  } else if (!selection.some(t=>found.has(t)) && mentions(/\b(?:aria-)?(?:default)?checked\b/i)) {
    found.add(checkbox).add(radio).add(switchControl);
  }
  if (found.has(toggle)) found.add(switchControl).add(accessibility);
  if (!fields.some(t=>found.has(t)) && mentions(/입력(?!\s*(?:폼|양식))/)) found.add(textInput);
  if (found.has(checkbox) || found.has(radio) || found.has(textInput) || found.has(passwordInput)) found.add(inputState);
  if (!parts.some(t=>found.has(t))) {
    if (mentions(/클릭/)) found.add(button);
    if (mentions(/\bloading\b|로딩|불러오는 중/i)) found.add(button).add(skeleton);
  }
  return found;
}

// The CLI and feedback command keep their flat array and title-based citation contract.
export function referencesFor(file:string, text:string):Reference[] {
  const references:Reference[] = [];
  for (const topic of topicsFor(file,text)) references.push(...topic.references);
  return references;
}

// In a mixed document a title valid elsewhere is not evidence for another named part.
// Unnamed sentences can depend on their heading; common terms apply across components.
export function matchesPassage(file:string, original:string, cited:Reference[]) {
  if (!parts.some(t=>t.match.test(original))) return true;
  const relevant = topicsFor(file,original);
  return cited.every(ref=>shared.some(t=>t.component===ref.component) ||
    parts.some(t=>relevant.has(t) && t.component===ref.component));
}

if (import.meta.main) {
  const topic = process.argv.slice(2).join(' ').trim();
  if (!topic) throw Error('Usage: bun refs.js <topic>');
  console.log(JSON.stringify(referencesFor('',topic),null,2));
}
