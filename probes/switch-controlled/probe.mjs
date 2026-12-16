import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

for (const name of ['@ark-ui/react', '@zag-js/react', '@zag-js/switch', 'react']) {
  const pkg = JSON.parse(await readFile(`node_modules/${name}/package.json`, 'utf8'));
  console.log(`${name} ${pkg.version}`);
}

const browser = await chromium.launch();
try {
  console.log(`Chromium ${browser.version()}`);
  const runs = [];
  for (let run = 0; run < 2; run++) {
    const page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const observations = [];
    try {
      for (const component of ['native', 'ark', 'zag']) {
        for (const [initial, action] of [['off', 'reject'], ['on', 'reject'], ['off', 'accept']]) {
          await page.goto('about:blank');
          await page.setContent(`<div id="root" data-component="${component}" data-initial="${initial}" data-action="${action}"></div>`);
          await page.addScriptTag({path: 'app.js'});
          await page.getByText('Notifications', {exact: true}).click();
          const observed = await page.locator('form').evaluate(form => ({
            parent: JSON.parse(form.querySelector('#parent').textContent),
            checked: form.querySelector('input').checked,
            track: form.querySelector('[data-part=control]')?.dataset.state ?? null,
            form: new FormData(form).getAll('notifications'),
            requests: JSON.parse(form.querySelector('#requests').textContent),
          }));
          const start = initial === 'on';
          assert.equal(observed.parent, action === 'accept' ? !start : start);
          assert.deepEqual(observed.requests, [!start]);
          if (observed.track !== null) assert.equal(observed.track, observed.parent ? 'checked' : 'unchecked');
          const aligned = observed.checked === observed.parent &&
            (observed.parent ? observed.form.length === 1 && observed.form[0] === 'on' : observed.form.length === 0);
          if (component === 'native' || action === 'accept') assert.equal(aligned, true);
          observations.push({component, initial, action, aligned, ...observed});
        }
      }
      assert.deepEqual(errors, []);
      runs.push(observations);
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(runs[0], runs[1], 'Chromium observations must reproduce');
  for (const observation of runs[0]) console.log(JSON.stringify(observation));
} finally {
  await browser.close();
}
