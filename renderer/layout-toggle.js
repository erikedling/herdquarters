// The terminal header's split / full window toggle: two segments, the current
// layout checked. Settings owns the layout; this asks settings to change it.
// sync() runs on every settings apply, so the toggle follows a change made
// anywhere, the Settings window included.
(function (root) {
  const ORDER = ['split', 'full'];
  const NAME = { split: 'Split view', full: 'Full window' };
  const current = (termLayout) => (termLayout === 'full' ? 'full' : 'split');

  // What each segment shows for a termLayout: checked, in the tab order, its tooltip.
  function segments(termLayout) {
    const now = current(termLayout);
    return ORDER.map((layout) => ({
      layout, checked: layout === now, tabIndex: layout === now ? 0 : -1,
      title: layout === now ? `${NAME[layout]} (current)` : `Switch to ${NAME[layout].toLowerCase()}`,
    }));
  }

  // The layout a keydown picks in the radio group, or null for one it leaves alone.
  // Alt, Ctrl and Cmd chords belong to the app and the system.
  function keyChoice({ key, altKey, ctrlKey, metaKey }, termLayout) {
    if (altKey || ctrlKey || metaKey) return null;
    const i = ORDER.indexOf(current(termLayout));
    if (key === 'ArrowRight' || key === 'ArrowDown') return ORDER[(i + 1) % ORDER.length];
    if (key === 'ArrowLeft' || key === 'ArrowUp') return ORDER[(i + ORDER.length - 1) % ORDER.length];
    if (key === 'Home') return ORDER[0];
    if (key === 'End') return ORDER[ORDER.length - 1];
    return null;
  }

  const api = { segments, keyChoice };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  const $group = root.document?.getElementById('term-layout');
  if (!$group) return;
  const layout = () => current(root.officeSettings?.get().termLayout);
  const choose = (l) => { if (l !== layout()) root.officeSettings.set({ termLayout: l }); };
  const $seg = (l) => $group.querySelector(`[data-layout="${l}"]`);

  function sync() {
    for (const s of segments(layout())) {
      const $b = $seg(s.layout);
      $b.setAttribute('aria-checked', String(s.checked));
      $b.tabIndex = s.tabIndex;
      $b.title = s.title;
    }
  }

  $group.addEventListener('click', (e) => { const $b = e.target.closest('[data-layout]'); if ($b) choose($b.dataset.layout); });
  $group.addEventListener('keydown', (e) => {
    const next = keyChoice(e, layout());
    if (!next) return;
    e.preventDefault();
    choose(next);
    $seg(next).focus();
  });

  root.officeLayoutToggle = { ...api, sync };
  sync();
})(typeof window !== 'undefined' ? window : globalThis);
