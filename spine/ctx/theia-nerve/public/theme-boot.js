/*
 * THEIA Obsidian theme boot. Paints deep obsidian (#09090b) before first paint.
 */
(function () {
  var themes = {
    'nerve-dark': ['dark', 'night-light', '#09090b'],
    'nerve-light': ['light', 'night-light', '#F3F5F9'],
    'workbench-night': ['dark', 'workbench', '#09090b'],
    'workbench-paper': ['light', 'workbench', '#F4F4F2'],
  };
  var fallback = 'workbench-night';
  var name = null;
  var moved = false;
  try {
    name = localStorage.getItem('oc-theme');
    moved = localStorage.getItem('oc-theme-default') === 'theia-obsidian-v2';
  } catch (e) {
    name = null;
  }
  if (name === 'light' || name === 'classic-light') name = 'nerve-light';
  if (!moved) name = fallback;
  var theme = themes[name] || themes[fallback];
  var root = document.documentElement;
  root.setAttribute('data-theme', theme[0]);
  root.setAttribute('data-world', theme[1]);
  root.style.colorScheme = theme[0];
  root.style.setProperty('--color-background', theme[2]);
  root.style.setProperty('--background', theme[2]);
})();
