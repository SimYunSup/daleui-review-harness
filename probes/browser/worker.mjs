import {createHash} from 'node:crypto';
import {chromium, firefox, webkit} from 'playwright';

let browser, engine, page, profile, story, offered;
const engines = new Map(Object.entries({chromium, firefox, webkit}));
const text = (value, max = 24000) => String(value).slice(0, max).replace(/[<>\x00-\x09\x0b-\x1f\x7f]/g, ' ');
const storyId = value => typeof value === 'string' && value.length <= 128 && /^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u.test(value);

async function close() {
  offered = page = profile = story = undefined;
  const current = browser;
  browser = undefined;
  await current?.close();
}

async function mount(next, requested, visitedStories = []) {
  if (!engines.has(next?.engine) || !['mouse', 'touch', 'keyboard'].includes(next.persona) ||
      !['more', 'no-preference'].includes(next.contrast) || !['reduce', 'no-preference'].includes(next.reducedMotion) ||
      ![next.width, next.height].every(n => Number.isInteger(n) && n > 0 && n <= 4096) ||
      (requested !== undefined && !storyId(requested))) throw Error('Invalid profile or story');
  if (engine !== next.engine || !browser?.isConnected()) {
    await close();
    engine = next.engine;
    browser = await engines.get(engine).launch();
  } else {
    await page?.context().close();
  }
  offered = story = undefined;
  profile = next;
  const {width, height, contrast, reducedMotion, persona} = profile;
  page = await browser.newPage({viewport: {width, height}, contrast, reducedMotion, hasTouch: persona === 'touch'});
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => { if (errors.length < 3) errors.push(text(error.message, 250)); });
  await page.setContent('<!doctype html><html lang="ko"><body><div id="root"></div></body></html>');
  const root = page.locator('#root');
  await root.evaluate((el, {requested, visitedStories}) => {
    el.dataset.story = requested ?? '';
    el.dataset.visited = JSON.stringify(visitedStories);
  }, {requested, visitedStories});
  await page.addStyleTag({path: '/home/bun/out/app.css'});
  await page.addScriptTag({path: '/home/bun/out/app.js'});
  try {
    await page.waitForFunction(() => document.getElementById('root')?.dataset.stories);
    const stories = JSON.parse(await root.getAttribute('data-stories'));
    if (!Array.isArray(stories) || !stories.length || stories.length > 200 || !stories.every(storyId)) throw Error('Invalid story list');
    const selected = requested ?? await root.getAttribute('data-story');
    if (!stories.includes(selected)) throw Error(`Unknown story ${selected}`);
    await page.waitForFunction(id => {
      const root = document.getElementById('root');
      return root?.dataset.ready === 'true' && root.dataset.story === id;
    }, selected);
    story = selected;
    return {...await observe(), stories};
  } catch (error) {
    if (errors.length) throw Error(`Story failed: ${errors.join('; ')}`);
    throw error;
  }
}

// Runs in the page. Build the same menu again just before acting, returning the
// actual element rather than interpreting the planner's text as a selector.
function inspect({persona, replay}) {
  const clean = (value, limit = 100) => String(value ?? '').replace(/[<>\s\x00-\x1f\x7f]+/g, ' ').trim().slice(0, limit);
  const attr = (el, key) => el.getAttribute(key);
  const role = el => attr(el, 'role') || (el.localName === 'input' ? el.type : el.localName);
  const label = el => clean(attr(el, 'aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent).join(' ') ||
    attr(el, 'aria-label') || el.labels?.[0]?.innerText || el.alt || el.placeholder || el.title || el.innerText ||
    (el.matches('input[type=button],input[type=submit],input[type=reset]') && el.value) ||
    el.closest('label')?.innerText || el.name || el.dataset.part);
  const focus = document.activeElement ?? document.body;
  const interactive = 'button,a[href],input:not([type=hidden]),select,textarea,label,summary,[tabindex],[contenteditable=true],[onclick],[role=button],[role=link],[role=checkbox],[role=switch],[role=radio],[role=option],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=tab],[role=slider],[role=combobox],[role=treeitem],[data-part=trigger],[data-part=control]';
  const candidates = document.querySelectorAll(`${interactive},[role],[data-part],#root > *,img,output`);
  const controls = [];
  const names = new Map();
  const counts = new Map();
  // Do not use DOM ids, generated classes or absolute DOM paths in action keys.
  for (const el of candidates) {
    if (controls.length >= 500) break;
    const name = clean(`${role(el)} ${label(el)}`, 150);
    const n = (counts.get(name) ?? 0) + 1;
    counts.set(name, n);
    names.set(el, {name, n});
    controls.push(el);
  }
  const target = el => {
    const entry = names.get(el);
    if (!entry) return clean(`${role(el)} ${el === document.body ? '' : label(el)}`, 150);
    const total = counts.get(entry.name);
    return total === 1 ? entry.name : `${entry.name} [${entry.n}/${total}]`;
  };
  const actions = new Map();
  const offer = (verb, el = document.body) => {
    const action = el === document.body ? verb : `${verb}: ${target(el)}`;
    if (actions.size < 100) actions.set(action, el);
  };
  const visible = el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && el.checkVisibility({opacityProperty: true, visibilityProperty: true});
  };
  if (persona === 'keyboard') {
    // The deterministic explorer takes the first untried action: offer the
    // focused widget's primary interaction before leaving it with Tab.
    if (focus !== document.body) {
      if (!focus.readOnly && (focus.isContentEditable || focus.matches('textarea,input:is([type=text],[type=email],[type=search],[type=url],[type=tel],[type=number],:not([type]))'))) {
        const sample = ({email: 'user@example.com', url: 'https://example.com', number: '42', tel: '123'})[focus.type] ?? 'DaleUI';
        if (focus.isContentEditable ? focus.textContent : focus.value) offer('clear', focus);
        offer(`type ${sample}`, focus);
      } else if (['radio', 'tab', 'slider', 'spinbutton', 'range'].includes(role(focus))) offer('ArrowRight', focus);
      else if (['select', 'combobox', 'listbox', 'menuitem', 'option'].includes(role(focus))) offer('ArrowDown', focus);
      else if (['a', 'link'].includes(role(focus))) offer('Enter', focus);
      else offer('Space', focus);
    }
    offer('Tab', focus);
    offer('Shift+Tab', focus);
    if (focus !== document.body) {
      for (const key of ['Space', 'Enter', 'Escape', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End']) offer(key, focus);
    } else if (document.querySelector('[role=dialog],[role=menu],[role=listbox],dialog[open],[aria-expanded=true]')) offer('Escape');
    if (document.documentElement.scrollHeight > innerHeight) {
      offer('PageDown', focus);
      offer('PageUp', focus);
    }
  } else {
    if (persona === 'mouse') {
      if (scrollY + innerHeight < document.documentElement.scrollHeight) offer('scroll down');
      if (scrollY > 0) offer('scroll up');
    }
    for (const el of controls) {
      if (!el.matches(interactive) || !visible(el) || el.closest('[inert],[aria-disabled=true],:disabled')) continue;
      // Playwright follows a label to its associated input even when a styled child is clicked.
      if (el.closest('label')?.control?.matches(':disabled,[aria-disabled=true]')) continue;
      const box = el.getBoundingClientRect();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      if (x >= 0 && x < innerWidth && y >= 0 && y < innerHeight && !el.contains(document.elementFromPoint(x, y))) continue;
      offer(persona === 'mouse' ? 'click' : 'tap', el);
      if (persona === 'mouse') offer('hover', el);
    }
  }
  if (replay !== undefined) return actions.get(replay) ?? null;

  const issues = new Set();
  let toggles = 0;
  const dom = [`focus: ${target(focus)}`, `text: ${clean(document.body.innerText, 4000)}`];
  const visual = [`viewport: ${innerWidth}x${innerHeight} scroll: ${Math.round(scrollX)},${Math.round(scrollY)}`];
  if (document.documentElement.scrollWidth > innerWidth + 1) issues.add('horizontal-overflow');
  if (focus !== document.body && focus.closest('[aria-hidden=true],[inert]')) issues.add('focus-hidden');
  const forms = new Map();
  for (const form of document.forms) {
    const data = new FormData(form);
    forms.set(form, data);
    const entries = [];
    for (const [key, value] of data) {
      if (entries.length === 50) break;
      entries.push([clean(key), clean(value)]);
    }
    dom.push(`FormData: ${JSON.stringify(entries)}`);
  }
  const check = (el, checked) => {
    const aria = attr(el, 'aria-checked');
    if (aria !== null && aria !== checked) issues.add('checked-aria-mismatch');
    const state = el.dataset.state;
    if (['checked', 'unchecked', 'indeterminate'].includes(state) && state !== ({true: 'checked', false: 'unchecked', mixed: 'indeterminate'})[checked]) issues.add('checked-visual-mismatch');
  };
  for (const el of controls) {
    const name = target(el);
    const state = [];
    for (const key of ['aria-checked', 'aria-expanded', 'aria-selected', 'aria-pressed', 'aria-disabled', 'aria-hidden', 'aria-invalid', 'aria-valuenow', 'data-part', 'data-state']) {
      if (el.hasAttribute(key)) state.push(`${key}=${clean(attr(el, key))}`);
    }
    if (el.matches(':disabled')) state.push('disabled');
    if (el.matches('input,select,textarea') && el.type !== 'password') state.push(`value=${clean(el.value)}`);
    if (el.matches('input[type=checkbox],input[type=radio]')) {
      if (visible(el) || (el.labels && Array.from(el.labels).some(visible))) toggles++;
      const checked = el.indeterminate ? 'mixed' : String(el.checked);
      state.push(`checked=${checked}`);
      check(el, checked);
      const group = el.closest('label,[data-part=root]');
      if (group?.querySelectorAll('input[type=checkbox],input[type=radio]').length === 1) {
        check(group, checked);
        for (const part of group.querySelectorAll('[data-part=control],[role=checkbox],[role=switch],[role=radio]')) check(part, checked);
      }
      const data = forms.get(el.form);
      if (data && el.name) {
        // Repeated names are normal for radio/checkbox groups and hidden fallbacks.
        const submitted = data.getAll(el.name).includes(el.value);
        const expected = el.checked && !el.matches(':disabled');
        const shared = submitted && !expected && Array.from(el.form.elements).some(other => other !== el && other.name === el.name && other.value === el.value &&
          !other.matches(':disabled') && (!other.matches('input[type=checkbox],input[type=radio]') || other.checked));
        if (submitted !== expected && !shared) issues.add('checked-formdata-mismatch');
      }
    } else if (['true', 'false', 'mixed'].includes(attr(el, 'aria-checked'))) check(el, attr(el, 'aria-checked'));
    dom.push(`${name} ${state.join(' ')}`);
    if (!visible(el)) {
      visual.push(`${name} hidden`);
      continue;
    }
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const flags = [];
    if (el.matches(':focus-visible')) flags.push('focus-visible');
    if (el.matches(':hover')) flags.push('hover');
    if (el.matches(interactive) && box.width > 2 && box.height > 2) {
      for (let ancestor = el.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        const css = getComputedStyle(ancestor);
        const b = ancestor.getBoundingClientRect();
        if ((['hidden', 'clip'].includes(css.overflowX) && (box.left < b.left - 1 || box.right > b.right + 1)) ||
            (['hidden', 'clip'].includes(css.overflowY) && (box.top < b.top - 1 || box.bottom > b.bottom + 1))) {
          flags.push('clipped');
          issues.add('clipped-control');
          break;
        }
      }
    }
    const bounds = [box.x, box.y, box.width, box.height].map(Math.round).join(',');
    visual.push(`${name} [${bounds}] ${flags.join(' ')} color=${style.color} bg=${style.backgroundColor} opacity=${style.opacity} border=${style.borderTop} outline=${style.outline} shadow=${clean(style.boxShadow)}`);
  }
  return {dom: dom.join('\n').slice(0, 24000), visual: visual.join('\n').slice(0, 24000), issues: [...issues], actions: [...actions.keys()], toggles};
}

async function observe() {
  await page.evaluate(async () => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const pending = document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime <= 500);
    if (pending.length) await Promise.race([Promise.allSettled(pending.map(a => a.finished)), new Promise(done => setTimeout(done, 550))]);
  });
  if (await page.locator('#root[data-ready=true]').count() !== 1) throw Error('Story is no longer mounted');
  const {toggles, ...state} = await page.evaluate(inspect, {persona: profile.persona});
  const tree = await page.locator('body').ariaSnapshot();
  // A visible labelled toggle may use a separate accessible proxy, but the
  // tree must still expose the choices. Exclude hidden form-only fallbacks.
  if (toggles > (tree.match(/^\s*- (?:checkbox|radio|switch|menuitemcheckbox|menuitemradio)\b/gm)?.length ?? 0)) state.issues.push('missing-accessible-control');
  if (/^\s*- (?:button|checkbox|radio|switch|textbox|slider|combobox|spinbutton|searchbox|link|tab)(?:$|:| \[)/m.test(tree)) state.issues.push('missing-accessible-name');
  const aria = text(tree.replace(/(\/url: )["']?#[^\n]*/g, '$1#'));
  if ((await page.pageErrors()).length) state.issues.push('page-error');
  const observation = {story, ...state, dom: text(state.dom), visual: text(state.visual), aria};
  const id = createHash('sha256').update(JSON.stringify(observation)).digest('hex').slice(0, 24);
  const png = await page.screenshot({type: 'png', caret: 'hide'});
  if (png.length > 768 * 1024) throw Error('Screenshot exceeds 1 MiB base64 limit');
  offered = new Set(state.actions);
  return {...observation, id, screenshot: png.toString('base64')};
}

async function act(action) {
  if (!offered?.has(action)) throw Error('Action not offered');
  const handle = await page.evaluateHandle(inspect, {persona: profile.persona, replay: action});
  try {
    const el = handle.asElement();
    if (!el) throw Error('Action target changed');
    offered = undefined;
    const [verb] = action.split(': ', 1);
    if (profile.persona === 'keyboard') {
      if (verb.startsWith('type ')) await page.keyboard.type(verb.slice(5));
      else if (verb === 'clear') {
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Backspace');
      } else await page.keyboard.press(verb);
    } else if (profile.persona === 'touch') await el.tap();
    else if (verb === 'hover') await el.hover();
    else if (verb === 'click') await el.click();
    else await page.mouse.wheel(0, Math.round(profile.height * .8) * (verb === 'scroll down' ? 1 : -1));
  } finally {
    await handle.dispose();
  }
  return observe();
}

async function dispatch(command) {
  try {
    switch (command?.op) {
      case 'mount': return await mount(command.profile, command.story, command.visitedStories);
      case 'reset':
        if (!story) throw Error('No mounted story');
        return await mount(profile, story);
      case 'act': return await act(command.action);
      default: throw Error('Invalid command');
    }
  } catch (error) {
    return {error: text(error.message, 1000)};
  }
}

// IPC
import {createInterface} from 'node:readline';
try {
  for await (const line of createInterface({input: process.stdin, crlfDelay: Infinity})) {
    let command;
    try { command = JSON.parse(line); } catch { command = null; }
    process.stdout.write(JSON.stringify(await dispatch(command)) + '\n');
  }
} finally {
  await close();
}
