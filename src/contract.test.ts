import {expect, test} from 'bun:test';
import {componentReference} from './contract';

test('component lookup keeps fenced examples, excludes sibling contracts, and refuses undocumented names', () => {
  const section = '## Button\r\n```tsx\r\n## NotAComponent\r\n```\r\n### 예시\r\n<Button disabled />';
  const manual = '# daleui\r\n\r\n' + section + '\r\n\r\n## ButtonGroup\r\ngroup only';
  expect(componentReference(manual, 'Button')).toBe(section);
  expect(componentReference(manual, 'NotAComponent')).toBeUndefined();
  expect(componentReference(manual, 'ButtonGroup')).toBe('## ButtonGroup\r\ngroup only');
});
