import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { Toggle } from './Toggle';

// https://github.com/DaleStudy/daleui/pull/1375#pullrequestreview-6001121554
// This case is injected beside Toggle in the reviewed revision, never imported on the host.
test('제어된 토글의 제출 값은 클릭 후에도 checked prop을 따른다', async () => {
  const user = userEvent.setup();
  const view = (checked: boolean) => (
    <form><Toggle name="alerts" label="알림" checked={checked} /></form>
  );
  const { container, rerender } = render(view(false));
  const form = container.querySelector('form')!;
  await user.click(screen.getByText('알림'));
  expect(new FormData(form).getAll('alerts')).toEqual([]);

  rerender(view(true));
  expect(new FormData(form).getAll('alerts')).toEqual(['on']);
});
