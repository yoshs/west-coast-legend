'use strict';

const patchStorageKey = 'easel-study-patches-v1';
const savedPatches = get('saved-patches');
const libraryStatus = get('library-status');
const libraryControls = [...document.querySelectorAll('label.control input, label.control select, #octave, #arp-mode')];
function snapshotSteps(sequenceSteps) {
  return sequenceSteps.map(step => ({value: step.slider.value, enabled: step.button.getAttribute('aria-pressed') === 'true'}));
}

function capturePatch(name) {
  return {
    name,
    version: 2,
    settings: Object.fromEntries(libraryControls.map(control => [control.id, control.value])),
    routes: [...patches].filter(([, patch]) => patch.checked).map(([key]) => key),
    steps: snapshotSteps(steps),
    stepsB: snapshotSteps(stepsB)
  };
}

const initialPatch = capturePatch('Initial Patch');
const manualPatches = new Map([
  ['slow-fm', {
    name: 'Chart 4 · Slow FM Vibrato',
    settings: {base: 69, range: 'low', rate: 378, modMode: 'fm', modWave: 'triangle',
      index: 3, wave: 'sine', hold: 180, decay: 1100},
    routes: [],
    cue: 'Turn on Hold and tap A4 on the Touch Keyboard to hear the slow pitch sweep.'
  }],
  ['ring', {
    name: 'Chart 4 · Ring Modulation',
    settings: {base: 69, range: 'audio', rate: 200, modMode: 'am', modWave: 'triangle',
      index: 100, wave: 'sine', hold: 140, decay: 470},
    routes: [],
    cue: 'Play the Touch Keyboard to hear ring modulation.'
  }],
  ['inverse-env', {
    name: 'Chart 11 · Envelope FM and Inverted Timbre',
    settings: {range: 'audio', rate: 400, modMode: 'fm', index: 8, timbre: 60,
      gate1: 'combo', opening: 35, attack: 45, hold: 70, decay: 440},
    routes: ['env:modIndex', 'invEnv:timbre'],
    cue: 'Play the Touch Keyboard to trigger the envelopes.'
  }],
  ['sequenced-rests', {
    name: 'Chart 14 · Sequenced Pitches and Rests',
    settings: {clock: 'pulser', period: 240, stages: 5, opening: 0, attack: 8, decay: 270},
    routes: ['step:pitch', 'env:gate'],
    volts: [0, 0.7, 0.3, 1, 1.2],
    muted: [1, 3],
    cue: 'Press Run A to hear the pitch sequence with rests.'
  }],
  ['rhythm-timbre', {
    name: 'Chart 15 · Sequencer Controls Rhythm and Timbre',
    settings: {clock: 'pulser', period: 310, stages: 5, stageZero: 1.2, base: 52,
      wave: 'triangle', timbre: 50, range: 'audio', rate: 200, modMode: 'fm',
      index: 13, attack: 8, decay: 280, opening: 0},
    routes: ['step:period', 'inverted:timbre', 'step:modPitch', 'env:gate'],
    volts: [0.45, 1.4, 0.85, 1.7, 1.1],
    cue: 'Press Run A. The stage voltage changes the pulser interval and timbre.'
  }],
  ['self-playing', {
    name: 'Self-Playing Patch · Figure 21',
    settings: {clock: 'pulser', pulser: 'loop', stages: 5, period: 420, attack: 18,
      hold: 20, decay: 330, gate1: 'combo', opening: 0, range: 'audio',
      rate: 400, modMode: 'fm', modWave: 'triangle', index: 33,
      stageZero: 1.2, wave: 'triangle', timbre: 38, base: 48, gateLevel: 0},
    routes: ['random:period', 'pulse:timbre', 'random2:decay', 'random2:pitch',
      'step:modPitch', 'env:gate', 'invEnv:modIndex'],
    volts: [0, 1, 0.5, 1.4, 2.4],
    cue: 'Press Run A to start the random voltage feedback patch.'
  }]
]);
let patchLibrary = [];
try {
  const stored = JSON.parse(localStorage.getItem(patchStorageKey) || '[]');
  if (Array.isArray(stored)) {
    patchLibrary = stored.filter(patch => typeof patch?.name === 'string' &&
      patch.settings && Array.isArray(patch.routes) && patch.steps?.length === steps.length);
  }
} catch {
  libraryStatus.textContent = 'Saved patches could not be read.';
}

function appendPatchOption(group, id, patch) {
  const option = document.createElement('option');
  option.value = id;
  option.textContent = patch.name;
  group.append(option);
}
for (const [id, patch] of manualPatches) {
  appendPatchOption(get('manual-patches'), 'manual-' + id, patch);
}

function updateLibrary(selected = '') {
  const userPatches = get('user-patches');
  userPatches.replaceChildren();
  userPatches.hidden = patchLibrary.length === 0;
  for (const [index, patch] of [...patchLibrary.entries()].reverse()) {
    appendPatchOption(userPatches, 'saved-' + index, patch);
  }
  savedPatches.value = selected;
  get('load-patch').disabled = !savedPatches.value;
}
savedPatches.onchange = () => {
  get('load-patch').disabled = !savedPatches.value;
};
updateLibrary();

get('save-patch').onclick = () => {
  const name = get('patch-name').value.trim();
  if (!name) {
    libraryStatus.textContent = 'Enter a name for this patch.';
    get('patch-name').focus();
    return;
  }
  const existing = patchLibrary.findIndex(patch => patch.name === name);
  const snapshot = capturePatch(name);
  try {
    const updated = [...patchLibrary];
    if (existing >= 0) updated.splice(existing, 1);
    updated.push(snapshot);
    localStorage.setItem(patchStorageKey, JSON.stringify(updated));
    patchLibrary = updated;
    updateLibrary('saved-' + (updated.length - 1));
    get('patch-name').value = '';
    libraryStatus.textContent = (existing < 0 ? 'Saved “' : 'Updated “') + name + '”.';
  } catch {
    libraryStatus.textContent = 'This browser could not save the patch.';
  }
};

function applyPatch(settings, routes, stageSettings, stageSettingsB = initialPatch.stepsB) {
  for (const [key, patch] of patches) patch.checked = routes.has(key);
  for (const [id, setting] of Object.entries(settings)) {
    const control = get(id);
    if (!control) continue;
    control.value = setting;
    control.dispatchEvent(new Event('input'));
  }
  get('octave').onchange();
  for (const [bank, snapshot] of [[steps, stageSettings], [stepsB, stageSettingsB]]) {
    for (const [index, step] of bank.entries()) {
      step.button.setAttribute('aria-pressed', String(snapshot[index].enabled));
      step.slider.value = snapshot[index].value;
      step.slider.oninput();
    }
  }
  if (selectedOutput) selectOutput(selectedOutput);
  refreshPatches();
  scheduleHeldVoiceRefresh();
}

async function loadManualPatch(id) {
  const patch = manualPatches.get(id);
  if (!patch) return;
  if (synced || chained) {
    const mode = synced ? 'sync' : 'chain';
    if (running || sequencerB.running) await operateTransport('A');
    await changeClockMode(mode);
  }
  const stageSettings = patch.volts
    ? patch.volts.map((value, index) => ({value, enabled: !patch.muted?.includes(index)}))
    : initialPatch.steps;
  applyPatch({...initialPatch.settings, ...patch.settings}, new Set(patch.routes), stageSettings);
  libraryStatus.textContent = 'Loaded “' + patch.name + '”. ' + patch.cue;
  return patch;
}

get('load-patch').onclick = () => {
  const selected = savedPatches.value;
  if (selected.startsWith('manual-')) {
    return loadManualPatch(selected.slice('manual-'.length));
  }
  const patch = selected === 'initial' ? initialPatch :
    selected.startsWith('saved-') ? patchLibrary[Number(selected.slice('saved-'.length))] : undefined;
  if (!patch) return;
  if (patch.version === 2) {
    applyPatch({...initialPatch.settings, ...patch.settings}, new Set(patch.routes), patch.steps, patch.stepsB);
  } else {
    const settings = {...initialPatch.settings, ...patch.settings, stageZero: '1.2'};
    const stages = patch.steps.map(step => ({...step, value: (Number(step.value) + 12) / 10}));
    applyPatch(settings, new Set(patch.routes), stages);
  }
  libraryStatus.textContent = 'Loaded “' + patch.name + '”.';
};
