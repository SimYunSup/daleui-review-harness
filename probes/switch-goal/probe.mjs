import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

// `journeys` comes from the harness; the page only supplies observations.
async function snapshot(page) {
  const form = page.locator('form');
  const state = await form.evaluate(async form => {
    // Wait for the browser to apply state changes and finish the real track/thumb transitions.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(form.getAnimations({subtree: true}).filter(a => a instanceof CSSTransition).map(a => a.finished));
    const input = form.querySelector('input[type=checkbox]:not([hidden])');
    const track = form.querySelector('[data-part=control]');
    const thumb = form.querySelector('[data-part=thumb]');
    const bounds = track.getBoundingClientRect();
    const knob = thumb.getBoundingClientRect();
    const offset = (knob.left + knob.right - bounds.left - bounds.right) / 2;
    const visible = bounds.width && bounds.height && knob.width && knob.height &&
      thumb.checkVisibility({opacityProperty: true, visibilityProperty: true});
    return {
      ...JSON.parse(form.querySelector('output').textContent),
      focused: document.activeElement === input, checked: input.checked,
      ariaChecked: input.getAttribute('aria-checked'), track: track.dataset.state ?? null,
      thumb: !visible ? 'hidden' : offset > 0 ? 'right' : offset < 0 ? 'left' : 'center',
      offset, background: getComputedStyle(track).backgroundColor, outline: getComputedStyle(track).outline,
      form: [...new FormData(form)],
    };
  });
  // A native checkbox need not carry an explicit aria-checked attribute. Check the
  // accessible name and effective state separately from both that attribute and FormData.
  const named = checked => ['checkbox', 'switch'].map(role => form.getByRole(role, {name: '알림 받기', exact: true, checked}))
    .reduce((a, b) => a.or(b)).count();
  const [on, off] = await Promise.all([named(true), named(false)]);
  return {...state, accessible: on + off === 1 ? on === 1 : null};
}

async function perform(page, journey, action) {
  switch (action) {
    case 'mount':
      await page.setContent(`<!doctype html><html lang="ko"><body><div id="root" data-mode="${journey.mode}" data-initial="${journey.initial}"></div></body></html>`);
      await page.addStyleTag({path: '../out/app.css'});
      await page.addScriptTag({path: '../out/app.js'});
      break;
    case 'Tab': case 'Space': await page.keyboard.press(action); break;
    case 'accept': await page.getByRole('button', {name: '요청 반영'}).click(); break;
    case 'reset': await page.getByRole('button', {name: '초기화'}).click(); break;
    default: throw Error(`Unknown action: ${action}`);
  }
}

async function observe(browser, journey) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5_000);
  const steps = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    for (const action of journey.actions) {
      if (action === 'Space' && !steps.at(-1).focused) break;
      try {
        await perform(page, journey, action);
        const state = await snapshot(page);
        if (errors.length) throw Error(errors.join('\n'));
        steps.push(state);
      } catch (error) {
        steps.push({error: error.message});
        break;
      }
    }
    return steps;
  } finally {
    await page.close();
  }
}

const versions = {};
for (const name of ['react', '@ark-ui/react', '@zag-js/switch', 'playwright']) {
  versions[name] = JSON.parse(await readFile(`node_modules/${name}/package.json`, 'utf8')).version;
}
const browser = await chromium.launch();
try {
  const attempts = [];
  for (let i = 0; i < 2; i++) {
    const observations = [];
    for (const journey of journeys) observations.push(await observe(browser, journey));
    attempts.push(observations);
  }
  console.log(JSON.stringify({versions: {...versions, chromium: browser.version()}, attempts}));
} finally {
  await browser.close();
}
