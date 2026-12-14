export const stages = ['prerequisites', 'packages', 'server', 'license', 'owner', 'clients', 'verify'];
export const installerStages = [...stages, 'recovery'];
const storageKey = '127vaults.setup-checklist.v1';
export function stepForAnchor(document, anchor, steps = stages) {
  return steps.indexOf(document.getElementById(anchor)?.closest('[data-setup-step]')?.dataset.setupStep ?? anchor);
}
export function readProgress(source, steps = stages) {
  try {
    const value = JSON.parse(source);
    if (value?.version !== 1 || !Number.isInteger(value.step) || value.step < 0 || value.step >= steps.length
      || !Array.isArray(value.completed) || value.completed.some(id => !steps.includes(id))) throw Error();
    return { version: 1, step: value.step, completed: [...new Set(value.completed)] };
  } catch { return { version: 1, step: 0, completed: [] }; }
}

export function mountChecklist(document, storage) {
  const root = document.getElementById('setup-checklist');
  if (!root) return;
  const installer = root.dataset.guide === 'installer';
  const steps = installer ? installerStages : stages;
  const key = installer ? storageKey + '.installer' : storageKey;
  let saved; try { saved = storage?.getItem(key); } catch { /* Resume is optional. */ }
  let progress = readProgress(saved, steps);
  const initialStep = progress.step;
  const panels = [...root.querySelectorAll('[data-setup-step]')];
  const back = root.querySelector('#setup-back'), next = root.querySelector('#setup-next');
  const links = [...root.querySelectorAll('[data-step-link]')];
  root.querySelector('.setup-navigation').hidden = false;
  const view = document.defaultView;
  const save = () => { try { storage?.setItem(key, JSON.stringify(progress)); } catch { /* Continue without storage. */ } };
  const render = (focus = false) => {
    panels.forEach((panel, index) => {
      panel.hidden = index !== progress.step;
    });
    root.querySelector('#setup-progress').textContent = `Step ${progress.step + 1} of ${steps.length}`;
    back.disabled = progress.step === 0;
    next.disabled = false;
    links.forEach(link => {
      if (link.dataset.stepLink === steps[progress.step]) link.setAttribute('aria-current', 'step');
      else link.removeAttribute('aria-current');
    });
    next.textContent = progress.step === steps.length - 1 ? 'Finish' : 'Next';
    if (focus) panels[progress.step].querySelector('h2').focus();
  };
  const navigate = step => {
    progress.step = step;
    const hash = '#' + steps[step];
    if (view.location.hash !== hash) view.history.pushState(null, '', hash);
    root.querySelector('#setup-finished').hidden = true;
    save(); render(true);
  };
  links.forEach(link => link.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(steps.indexOf(link.dataset.stepLink));
  }));
  root.querySelectorAll('pre').forEach(block => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'setup-copy'; button.textContent = 'Copy';
    button.setAttribute('aria-label', 'Copy command');
    button.addEventListener('click', async () => {
      try {
        await document.defaultView.navigator.clipboard.writeText(block.querySelector('code').textContent);
        button.textContent = 'Copied';
      } catch { button.textContent = 'Select and copy'; }
    });
    block.append(button);
  });
  back.addEventListener('click', () => { if (progress.step > 0) navigate(progress.step - 1); });
  next.addEventListener('click', () => {
    root.querySelector('#setup-finished').hidden = true;
    if (progress.step < steps.length - 1) navigate(progress.step + 1);
    else root.querySelector('#setup-finished').hidden = false;
  });
  root.querySelector('#setup-reset').addEventListener('click', () => {
    progress = readProgress(null, steps); navigate(0);
  });
  const openAnchor = () => {
    const anchor = view?.location.hash.slice(1);
    if (!anchor) { progress.step = initialStep; render(); return; }
    const target = document.getElementById(anchor);
    const step = stepForAnchor(document, anchor, steps);
    if (step < 0) return;
    progress.step = step;
    root.querySelector('#setup-finished').hidden = true;
    save(); render();
    const heading = target?.matches('section') ? target.querySelector('h2') : target;
    if (heading) {
      if (heading.matches('summary')) heading.parentElement.open = true;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView();
    }
  };
  render();
  openAnchor();
  view?.addEventListener('hashchange', openAnchor);
}

if (typeof document !== 'undefined') {
  let storage; try { storage = window.localStorage; } catch { /* Private browsing may disable it. */ }
  mountChecklist(document, storage);
}
