// The terminal header's split / full window toggle: a radio group of two
// segments that shows the layout in effect and changes it by click or key.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { segments, keyChoice } = require('../renderer/layout-toggle');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'layout-toggle.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');

test('the segment for the layout in effect is checked and is the one Tab reaches', () => {
  assert.deepStrictEqual(segments('split').map((s) => [s.layout, s.checked, s.tabIndex]), [['split', true, 0], ['full', false, -1]]);
  assert.deepStrictEqual(segments('full').map((s) => [s.layout, s.checked, s.tabIndex]), [['split', false, -1], ['full', true, 0]]);
});

test('a missing or unknown layout shows split, the default', () => {
  for (const l of [undefined, null, '', 'wide']) assert.deepStrictEqual(segments(l).map((s) => s.checked), [true, false], String(l));
});

test('the tooltips say which layout is in effect and what the other one does', () => {
  assert.deepStrictEqual(segments('split').map((s) => s.title), ['Split view (current)', 'Switch to full window']);
  assert.deepStrictEqual(segments('full').map((s) => s.title), ['Switch to split view', 'Full window (current)']);
});

test('arrow keys move to the other layout, Home and End pick the first and last', () => {
  for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) {
    assert.strictEqual(keyChoice({ key }, 'split'), 'full', key);
    assert.strictEqual(keyChoice({ key }, 'full'), 'split', key);
  }
  assert.strictEqual(keyChoice({ key: 'Home' }, 'full'), 'split');
  assert.strictEqual(keyChoice({ key: 'End' }, 'split'), 'full');
  assert.strictEqual(keyChoice({ key: 'ArrowRight', shiftKey: true }, 'split'), 'full');
});

test('other keys, and arrows with Alt, Ctrl or Cmd, are left to the browser', () => {
  for (const key of ['Enter', ' ', 'Tab', 'a', 'Escape']) assert.strictEqual(keyChoice({ key }, 'split'), null, key);
  for (const mod of ['altKey', 'ctrlKey', 'metaKey']) {
    for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) assert.strictEqual(keyChoice({ key, [mod]: true }, 'split'), null, `${mod}+${key}`);
  }
});

test('the header has the radio group in place of the old ⤢ button', () => {
  const group = html.match(/<div id="term-layout"[^>]*>[\s\S]*?<\/div>/)?.[0];
  assert.ok(group, 'no #term-layout group');
  assert.match(group, /role="radiogroup"/);
  assert.match(group, /aria-label="Terminal layout"/);
  const radios = [...group.matchAll(/<button[^>]*role="radio"[^>]*data-layout="(\w+)"[^>]*aria-label="([^"]+)"/g)].map((m) => [m[1], m[2]]);
  assert.deepStrictEqual(radios, [['split', 'Split view'], ['full', 'Full window']]);
  assert.ok(!html.includes('⤢'));
  // it runs after the panel markup and before settings.js, whose apply() calls sync()
  assert.ok(html.indexOf('src="layout-toggle.js"') < html.indexOf('src="settings.js"'));
});

// The toggle in a stand-in page: two segments, settings that record each change.
function page(termLayout) {
  const handlers = {};
  const seg = (layout) => ({
    dataset: { layout }, attrs: {}, tabIndex: 0, title: '', focused: false,
    setAttribute(k, v) { this.attrs[k] = v; },
    closest() { return this; },
    focus() { this.focused = true; },
  });
  const segs = { split: seg('split'), full: seg('full') };
  const $group = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    querySelector: (sel) => segs[sel.match(/data-layout="(\w+)"/)[1]],
  };
  const settings = { termLayout, sets: [] };
  const window = {
    document: { getElementById: (id) => (id === 'term-layout' ? $group : null) },
    officeSettings: { get: () => ({ termLayout: settings.termLayout }), set(p) { settings.sets.push({ ...p }); Object.assign(settings, p); window.officeLayoutToggle.sync(); } },
  };
  vm.runInNewContext(src, { window });
  const key = (k, mods = {}) => { const e = { key: k, ...mods, prevented: false, preventDefault() { this.prevented = true; } }; handlers.keydown(e); return e; };
  return { segs, settings, window, click: (layout) => handlers.click({ target: segs[layout] }), key };
}

test('on load the segments show the saved layout', () => {
  const { segs } = page('full');
  assert.strictEqual(segs.full.attrs['aria-checked'], 'true');
  assert.strictEqual(segs.split.attrs['aria-checked'], 'false');
  assert.strictEqual(segs.full.tabIndex, 0);
  assert.strictEqual(segs.full.title, 'Full window (current)');
});

test('clicking the other segment switches the layout; clicking the current one does nothing', () => {
  const p = page('split');
  p.click('split');
  assert.deepStrictEqual(p.settings.sets, []);
  p.click('full');
  assert.deepStrictEqual(p.settings.sets, [{ termLayout: 'full' }]);
  assert.strictEqual(p.segs.full.attrs['aria-checked'], 'true');
});

test('an arrow key switches the layout and takes the focus to the new segment', () => {
  const p = page('split');
  const e = p.key('ArrowRight');
  assert.ok(e.prevented);
  assert.deepStrictEqual(p.settings.sets, [{ termLayout: 'full' }]);
  assert.ok(p.segs.full.focused);
  const other = p.key('Tab');
  assert.ok(!other.prevented);
  const chord = p.key('ArrowLeft', { metaKey: true });
  assert.ok(!chord.prevented);
  assert.strictEqual(p.settings.sets.length, 1);
});

test('a layout changed somewhere else shows after sync()', () => {
  const p = page('split');
  p.settings.termLayout = 'full';
  p.window.officeLayoutToggle.sync();
  assert.strictEqual(p.segs.full.attrs['aria-checked'], 'true');
  assert.strictEqual(p.segs.split.tabIndex, -1);
});

test('the lit segment\'s icon and focus ring stand out from the accent in every theme, mode and style', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'style.css'), 'utf8');
  assert.match(css, /\.termpanel-toggle button\[aria-checked="true"\] \{ background: var\(--accent\); color: var\(--panel\); \}/);
  // focus only ever sits on the lit segment, so its ring is held to the same color
  assert.match(css, /\.termpanel-toggle button:focus-visible \{ outline: 2px solid var\(--panel\); outline-offset: -4px; \}/);
  const { THEMES, STYLES } = require('../renderer/themes');
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const palettes = [...THEMES.flatMap((t) => [[`${t.id} dark`, t.dark], [`${t.id} light`, t.light]]), ...STYLES.filter((s) => s.colors).map((s) => [s.id, s.colors])];
  // 3:1 is what WCAG asks of an icon that carries meaning.
  for (const [name, c] of palettes) assert.ok(contrast(c.panel, c.accent) >= 3, `${name}: ${contrast(c.panel, c.accent).toFixed(2)}`);
});
