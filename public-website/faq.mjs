const tools = document.querySelector('.faq-tools');
const query = tools.querySelector('input');
const topic = tools.querySelector('select');
const status = tools.querySelector('[role=status]');
const support = tools.querySelector('a');
const answers = Array.from(document.querySelectorAll('#answers article'), article => {
  const category = article.querySelector('.kicker').textContent.split(' / ')[1].toLowerCase();
  const text = Array.from(article.querySelectorAll('h2, p'), node => node.textContent).join(' ');
  return { article, category, text: (category + ' ' + text).toLowerCase() };
});
for (const category of [...new Set(answers.map(answer => answer.category))].sort()) {
  topic.add(new Option(category[0].toUpperCase() + category.slice(1), category));
}

function filterAnswers() {
  const words = query.value.toLowerCase().trim().split(/\s+/);
  let visible = 0;
  for (const { article, category, text } of answers) {
    article.hidden = Boolean(topic.value && topic.value !== category) || !words.every(word => text.includes(word));
    if (!article.hidden) visible++;
  }
  status.textContent = visible ? visible + (visible === 1 ? ' answer' : ' answers') : 'No answers found. Try fewer words or reset the filters.';
  support.hidden = visible > 0;
}

function reset() {
  query.value = '';
  topic.value = '';
  filterAnswers();
}

tools.querySelector('button').addEventListener('click', () => {
  reset();
  query.focus();
});
query.addEventListener('input', filterAnswers);
topic.addEventListener('change', filterAnswers);
window.addEventListener('hashchange', () => {
  const match = answers.find(({ article }) => '#' + article.id === location.hash);
  if (match?.article.hidden) {
    reset();
    match.article.scrollIntoView();
  }
});
tools.hidden = false;
filterAnswers();

// Only local topic choices are needed. Never request identifiers or credentials.
const recovery = document.querySelector('.faq-recovery');
const symptom = recovery.querySelector('select');
const path = document.getElementById('recovery-path');
const paths = new Map([
  ['new', {
    steps: [
      'Keep the original device accessible while you set up its replacement.',
      'Connect to your existing server and finish device approval while online.',
      'Sync and open recent items before retiring the original device.',
    ],
    answers: ['switch-devices', 'travel'],
  }],
  ['lost', {
    steps: [
      'Use another trusted device to revoke access for the missing device. Ask your administrator for help if necessary.',
      'Use remote lock or wipe if available. Revocation alone cannot remove a local copy.',
      'Change passwords that may have been exposed and close active sessions with those services.',
    ],
    answers: ['lost-device', 'compromise', 'support-details'],
  }],
  ['offline', {
    steps: [
      'Keep the installed app and its local data in place.',
      'Check whether a previously synced device can unlock its local copy.',
      'Check your private network connection or contact your server operator. Reconnect and sync before moving to another device.',
    ],
    answers: ['server-offline', 'offline-first', 'network-access'],
  }],
  ['account', {
    steps: [
      'Manage shows licenses and subscriptions. Open your vault app or private server address for saved items.',
      'Check the selected server and vault, then clear search filters.',
      'Sync the device where you last changed the item and then the device you are using now.',
    ],
    answers: ['sign-in', 'private-vaults', 'support-details'],
  }],
  ['fill', {
    steps: [
      'Check the website address against a trusted bookmark before filling.',
      'Unlock the intended vault source, then clear filters and check the saved website.',
      'If the login was just changed, sync the original device and then your current one.',
    ],
    answers: ['extension-login', 'connections'],
  }],
  ['credentials', {
    steps: [
      'Keep any device with a working local copy intact. Avoid clearing app data or reinstalling.',
      'Look for the recovery material saved when you set up the vault.',
      'Ask your administrator which recovery options are available. Signing in to Manage cannot unlock vault contents.',
    ],
    answers: ['sign-in', 'server-visibility', 'support-details'],
  }],
]);

function showRecoveryPath() {
  path.replaceChildren();
  const guide = paths.get(symptom.value);
  if (!guide) return;
  const steps = document.createElement('ol');
  for (const text of guide.steps) {
    const item = document.createElement('li');
    item.textContent = text;
    steps.append(item);
  }
  path.append(steps);
  for (const id of guide.answers) {
    const article = document.getElementById(id);
    if (!article) continue;
    const link = document.createElement('a');
    link.href = '#' + id;
    link.textContent = article.querySelector('h2').textContent;
    link.addEventListener('click', () => {
      if (article.hidden) reset();
      article.tabIndex = -1;
      article.focus({ preventScroll: true });
    });
    path.append(link);
  }
}
symptom.addEventListener('change', showRecoveryPath);
recovery.hidden = false;
showRecoveryPath();

const checklists = {
  travel: {
    title: 'Travel offline',
    steps: [
      'While connected, finish device approval for the device you will take.',
      'Confirm access to your unlock credentials. Keep them off this checklist.',
      'Sync the devices where you recently changed items.',
      'Sync the travel device and resolve conflicts or unverified changes.',
      'Open a recent item in each vault you will need.',
      'Disconnect from the network and test an offline unlock in Desktop, the CLI or the installed web app.',
      'Reconnect before leaving and resolve any missing items. Sync again after the trip.',
    ],
  },
  switch: {
    title: 'Switch devices',
    steps: [
      'Keep the old device and its local copy intact until the new device works.',
      'Check your unlock credentials and recovery material. Keep them off this checklist.',
      'Sync the old device and resolve any queued changes or conflicts.',
      'Install the client and connect to the existing private server using trusted setup information.',
      'Sign in, complete approval and sync the new device.',
      'Compare recent items from each vault on the two devices and test unlocking again.',
      'If you are retiring the old device, revoke its access and remove its local data before handing it over.',
    ],
  },
};
const preparation = document.getElementById('preparation');
const steps = document.getElementById('preparation-steps');
const progress = document.getElementById('preparation-progress');
const resetPreparation = document.getElementById('reset-preparation');
const complete = { travel: new Set(), switch: new Set() };
let activeChecklist = 'travel';

function updateProgress() {
  const total = checklists[activeChecklist].steps.length;
  const done = complete[activeChecklist].size;
  progress.textContent = done + ' of ' + total + ' steps checked' +
    (done === total ? '. Tick marks reflect your review. The site cannot check your device.' : '');
  resetPreparation.disabled = done === 0;
}

function renderChecklist() {
  const checklist = checklists[activeChecklist];
  steps.replaceChildren();
  for (const [index, instruction] of checklist.steps.entries()) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.autocomplete = 'off';
    box.checked = complete[activeChecklist].has(index);
    box.addEventListener('change', () => {
      if (box.checked) complete[activeChecklist].add(index);
      else complete[activeChecklist].delete(index);
      updateProgress();
    });
    label.append(box, document.createTextNode(instruction));
    steps.append(label);
  }
  updateProgress();
}

for (const radio of preparation.querySelectorAll('input[type=radio]')) {
  radio.checked = radio.value === activeChecklist;
  radio.addEventListener('change', () => {
    if (!radio.checked || !Object.hasOwn(checklists, radio.value)) return;
    activeChecklist = radio.value;
    renderChecklist();
  });
}
resetPreparation.addEventListener('click', () => {
  complete[activeChecklist].clear();
  renderChecklist();
  steps.querySelector('input').focus();
});
document.getElementById('save-preparation').addEventListener('click', () => {
  const { title, steps } = checklists[activeChecklist];
  const text = ['127 Vaults - ' + title, '',
    ...steps.map((step, index) => (complete[activeChecklist].has(index) ? '[x] ' : '[ ] ') + step),
    '', 'Keep credentials and recovery material off this checklist.', ''].join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  link.download = '127vaults-' + activeChecklist + '-checklist.txt';
  try { link.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000); }
});
function revealChecklist() {
  if (location.hash !== '#preparation') return;
  preparation.open = true;
  preparation.scrollIntoView();
}
preparation.parentElement.hidden = false;
renderChecklist();
revealChecklist();
window.addEventListener('hashchange', revealChecklist);
