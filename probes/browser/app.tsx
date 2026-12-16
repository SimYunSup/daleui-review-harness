import React, {useLayoutEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {composeStories} from '@storybook/react';
import * as examples from 'harness:COMPONENT.stories.tsx';

const root = document.querySelector<HTMLDivElement>('#root')!;
const stories = composeStories(examples);
// Preserve native ESM namespace ordering even when bundled into a script.
const names = Object.keys(stories).sort();
if (!names.length || names.length > 200 || names.some(name => !/^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/.test(name))) {
  throw Error('Expected 1–200 stories with valid export names');
}
root.dataset.stories = JSON.stringify(names);
const visited = new Set<string>(JSON.parse(root.dataset.visited ?? '[]'));
const ordered = names.includes('Default') ? ['Default', ...names.filter(name => name !== 'Default')] : names;
const selected = root.dataset.story || ordered.find(name => !visited.has(name)) || ordered[0];
if (!names.includes(selected)) throw Error('Unknown story export');
root.dataset.story = selected;
const Story = stories[selected];

// Reproduce Storybook's canvas padding and centering without its manager UI.
const layout = Story.parameters.layout;
if (layout !== 'fullscreen') document.body.style.padding = '1rem';
if (layout === 'centered') {
  Object.assign(document.body.style, {display: 'flex', minHeight: '100vh', alignItems: 'center', justifyContent: 'center'});
}

function Canvas() {
  useLayoutEffect(() => { root.dataset.ready = 'true'; }, []);
  return <Story/>;
}

createRoot(root).render(<Canvas/>);
