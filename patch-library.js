'use strict';

const patchStorageKey = 'easel-study-patches-v1';
const savedPatches = get('saved-patches');
const libraryStatus = get('library-status');
const libraryControls = [...document.querySelectorAll('label.control input, label.control select, #octave, #arp-mode, #gate-triggerA, #gate-triggerB')];
function snapshotSteps(sequenceSteps) {
  return sequenceSteps.map(step => ({value: step.slider.value, enabled: step.button.getAttribute('aria-pressed') === 'true'}));
}

function capturePatch(name) {
  return {
    name,
    version: 2,
    clockMode: currentClockMode(),
    keyboardHold: captureKeyboardHold(),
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
  updatePatchActions();
}
function updatePatchActions() {
  get('load-patch').disabled = !savedPatches.value;
  get('export-patch').disabled = !savedPatches.value.startsWith('saved-');
}
savedPatches.onchange = updatePatchActions;
updateLibrary();

const presetManager = get('preset-manager');
const managerPatches = get('manager-patches');
const managerStatus = get('manager-status');
const deletePreset = get('delete-preset');

function refreshPresetManager(message = '') {
  managerPatches.replaceChildren();
  for (const [index, patch] of [...patchLibrary.entries()].reverse()) {
    appendPatchOption(managerPatches, String(index), patch);
  }
  managerPatches.selectedIndex = -1;
  managerPatches.disabled = !patchLibrary.length;
  deletePreset.disabled = true;
  managerStatus.textContent = message || (patchLibrary.length ? '' : 'No saved patches.');
}

get('open-preset-manager').onclick = () => {
  refreshPresetManager();
  presetManager.showModal();
};
get('close-preset-manager').onclick = () => presetManager.close();
managerPatches.onchange = () => {
  deletePreset.disabled = managerPatches.value === '';
};
deletePreset.onclick = () => {
  if (managerPatches.value === '') return;
  const index = Number(managerPatches.value);
  const patch = patchLibrary[index];
  if (!patch || !window.confirm('Delete “' + patch.name + '” from My Patches?')) return;
  const selected = selectedUserPatch();
  const updated = patchLibrary.filter((_, savedIndex) => savedIndex !== index);
  try {
    localStorage.setItem(patchStorageKey, JSON.stringify(updated));
  } catch {
    managerStatus.textContent = 'This browser could not delete the patch.';
    return;
  }
  patchLibrary = updated;
  const selection = selected ? updated.indexOf(selected) : -1;
  updateLibrary(selected ? (selection < 0 ? '' : 'saved-' + selection) : savedPatches.value);
  const message = 'Deleted “' + patch.name + '”.';
  libraryStatus.textContent = message;
  refreshPresetManager(message);
  get('close-preset-manager').focus();
};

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

function selectedUserPatch() {
  const selected = savedPatches.value;
  return selected.startsWith('saved-') ? patchLibrary[Number(selected.slice('saved-'.length))] : undefined;
}

function currentPatchVersion(patch) {
  if (patch.version === 2) {
    return {...patch, settings: {...initialPatch.settings, ...patch.settings}, stepsB: patch.stepsB ?? initialPatch.stepsB};
  }
  return {
    ...patch,
    version: 2,
    settings: {...initialPatch.settings, ...patch.settings, stageZero: '1.2'},
    steps: patch.steps.map(step => ({...step, value: (Number(step.value) + 12) / 10})),
    stepsB: initialPatch.stepsB
  };
}

async function loadUserPatch(patch) {
  const current = currentPatchVersion(patch);
  if (current.keyboardHold) setKeyboardHold(false);
  applyPatch(current.settings, new Set(current.routes), current.steps, current.stepsB);
  const hold = current.keyboardHold ? restoreKeyboardHold(current.keyboardHold) : '';
  if (current.clockMode !== undefined) await setClockMode(current.clockMode);
  return hold;
}

get('load-patch').onclick = async () => {
  const selected = savedPatches.value;
  if (selected.startsWith('manual-')) {
    return loadManualPatch(selected.slice('manual-'.length));
  }
  const patch = selected === 'initial' ? initialPatch : developerPatches.get(selected) ?? selectedUserPatch();
  if (!patch) return;
  const audioStatus = await loadUserPatch(patch);
  libraryStatus.textContent = 'Loaded “' + patch.name + '”.' + audioStatus;
};

const patchFile = get('patch-file');
const patchFileFormat = 'west-coast-legend.patch';
const patchFileLimit = 64 * 1024;

function checkedSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid control settings.');
  const settings = {...initialPatch.settings};
  for (const control of libraryControls) {
    if (!Object.hasOwn(input, control.id)) continue;
    const raw = input[control.id];
    if ((typeof raw !== 'string' && typeof raw !== 'number') || String(raw).trim() === '') {
      throw new Error('Invalid value for ' + control.id + '.');
    }
    const setting = String(raw);
    const allowed = control.id === 'arp-mode' ? ['off', 'ascending', 'random'] :
      control.options ? [...control.options].map(option => option.value) : null;
    const numeric = Number(setting);
    if (allowed ? !allowed.includes(setting) :
      !Number.isFinite(numeric) || numeric < Number(control.min) || numeric > Number(control.max)) {
      throw new Error('Invalid value for ' + control.id + '.');
    }
    settings[control.id] = setting;
  }
  return settings;
}

function checkedStages(bank, size) {
  if (!Array.isArray(bank) || bank.length !== size) throw new Error('Invalid sequence length.');
  return bank.map(stage => {
    const raw = stage?.value;
    const numeric = Number(raw);
    if ((typeof raw !== 'number' && typeof raw !== 'string') || String(raw).trim() === '' ||
      !Number.isFinite(numeric) || numeric < 0 || numeric > 10 || typeof stage?.enabled !== 'boolean') {
      throw new Error('Invalid stage voltage or state.');
    }
    return {value: String(numeric), enabled: stage.enabled};
  });
}

function checkedKeyboardHold(hold) {
  if (hold === undefined) return;
  if (typeof hold?.enabled !== 'boolean' || !Array.isArray(hold.notes) ||
      hold.notes.length > touchKeys.size || (!hold.enabled && hold.notes.length) ||
      hold.notes.some(note => !touchKeys.has(note))) {
    throw new Error('Invalid held keyboard notes.');
  }
  return {enabled: hold.enabled, notes: [...new Set(hold.notes)]};
}

function readSharedPatch(data) {
  return validatePatchFile(JSON.parse(data));
}

function validatePatchFile(file) {
  if (file?.format !== patchFileFormat || file.version !== 1 || file.patch?.version !== 2) {
    throw new Error('Choose a compatible West Coast Legend patch file.');
  }
  const patch = file.patch;
  const name = typeof patch.name === 'string' ? patch.name.trim() : '';
  if (!name || name.length > 48) throw new Error('Invalid patch name.');
  if (!Array.isArray(patch.routes) || patch.routes.some(route => typeof route !== 'string')) {
    throw new Error('Invalid patch connections.');
  }
  if (patch.clockMode !== undefined && !['independent', 'sync', 'chain'].includes(patch.clockMode)) {
    throw new Error('Invalid sequencer clock mode.');
  }
  return {
    name, version: 2,
    clockMode: patch.clockMode,
    keyboardHold: checkedKeyboardHold(patch.keyboardHold),
    settings: checkedSettings(patch.settings),
    routes: [...new Set(patch.routes.filter(route => patches.has(route)))],
    steps: checkedStages(patch.steps, steps.length),
    stepsB: checkedStages(patch.stepsB, stepsB.length)
  };
}

function uniqueImportName(name) {
  const names = new Set(patchLibrary.map(patch => patch.name));
  let candidate = name;
  for (let index = 2; names.has(candidate); index++) {
    const suffix = ' (' + index + ')';
    candidate = name.slice(0, 48 - suffix.length) + suffix;
  }
  return candidate;
}

get('export-patch').onclick = () => {
  const patch = selectedUserPatch();
  if (!patch) return;
  const file = {format: patchFileFormat, version: 1, patch: currentPatchVersion(patch)};
  const blob = new Blob([JSON.stringify(file, null, 2)], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = (patch.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'patch') + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  libraryStatus.textContent = 'Exported “' + patch.name + '”.';
};

get('import-patch').onclick = () => patchFile.click();
patchFile.onchange = async () => {
  const file = patchFile.files[0];
  patchFile.value = '';
  if (!file) return;
  let patch;
  try {
    if (file.size > patchFileLimit) throw new Error('Patch file is too large.');
    patch = readSharedPatch(await file.text());
  } catch (error) {
    libraryStatus.textContent = 'Could not import patch. ' + error.message;
    return;
  }
  patch.name = uniqueImportName(patch.name);
  const updated = [...patchLibrary, patch];
  try {
    localStorage.setItem(patchStorageKey, JSON.stringify(updated));
  } catch {
    libraryStatus.textContent = 'This browser could not save the imported patch.';
    return;
  }
  patchLibrary = updated;
  updateLibrary('saved-' + (updated.length - 1));
  const audioStatus = await loadUserPatch(patch);
  libraryStatus.textContent = 'Imported and loaded “' + patch.name + '”.' + audioStatus;
};

const developerPatches = new Map([
  ["developer-on-the-road", validatePatchFile({
    "format": "west-coast-legend.patch",
    "version": 1,
    "patch": {
      "name": "On The Road",
      "version": 2,
      "clockMode": "independent",
      "keyboardHold": {
        "enabled": true,
        "notes": [
          50,
          55,
          58,
          53,
          62,
          70,
          65
        ]
      },
      "settings": {
        "stages": "5",
        "gate-triggerA": "on",
        "tempo": "94",
        "stageZero": "0",
        "stageScale": "10",
        "stagesB": "5",
        "gate-triggerB": "off",
        "tempoB": "67",
        "stageZeroB": "0",
        "stageScaleB": "10",
        "pulser": "loop",
        "clock": "tempo",
        "period": "280",
        "noiseColor": "brown",
        "noiseBits": "0.39",
        "wave": "triangle",
        "timbreType": "fold",
        "timbre": "43",
        "base": "48",
        "range": "low",
        "modWave": "sine",
        "modMode": "am",
        "rate": "587",
        "index": "36",
        "gate1": "lowpass",
        "gate2": "combo",
        "gateSource": "mod",
        "opening": "66",
        "gateLevel": "32",
        "attack": "13",
        "hold": "0",
        "decay": "459",
        "randomMode1": "markov",
        "randomMode2": "uniform",
        "randomLevel1": "100",
        "randomLevel2": "100",
        "delayTime": "340",
        "delayFeedback": "35",
        "delayMix": "20",
        "reverb": "57",
        "volume": "80",
        "octave": "4",
        "arp-rate": "1.2",
        "arp-pattern": "random",
        "arp-mode": "random",
        "portamento": "0.3"
      },
      "routes": [
        "step:pitch",
        "stepB:timbre",
        "lfo:decay",
        "random:modPitch",
        "random:modIndex",
        "random2:gate",
        "random2:attack",
        "keyCV:filter"
      ],
      "steps": [
        {
          "value": "0",
          "enabled": true
        },
        {
          "value": "0.7",
          "enabled": true
        },
        {
          "value": "0.3",
          "enabled": true
        },
        {
          "value": "1.2",
          "enabled": true
        },
        {
          "value": "0.5",
          "enabled": true
        }
      ],
      "stepsB": [
        {
          "value": "0",
          "enabled": true
        },
        {
          "value": "2.3",
          "enabled": true
        },
        {
          "value": "0.61",
          "enabled": true
        },
        {
          "value": "7.84",
          "enabled": true
        },
        {
          "value": "0.87",
          "enabled": true
        }
      ]
    }
  })],
  ["developer-yoake", validatePatchFile({
    "format": "west-coast-legend.patch",
    "version": 1,
    "patch": {
      "name": "Yoake",
      "version": 2,
      "clockMode": "independent",
      "keyboardHold": {
        "enabled": true,
        "notes": [
          48,
          57,
          62,
          52,
          69,
          65,
          72,
          55
        ]
      },
      "settings": {
        "stages": "5",
        "gate-triggerA": "on",
        "tempo": "66",
        "stageZero": "3.35",
        "stageScale": "10",
        "stagesB": "5",
        "gate-triggerB": "on",
        "tempoB": "40",
        "stageZeroB": "5.44",
        "stageScaleB": "10",
        "pulser": "loop",
        "clock": "pulser",
        "period": "2503",
        "noiseColor": "white",
        "noiseBits": "5.68",
        "wave": "triangle",
        "timbreType": "fold",
        "timbre": "66",
        "base": "53.64",
        "range": "low",
        "modWave": "sine",
        "modMode": "am",
        "rate": "464",
        "index": "36",
        "gate1": "lowpass",
        "gate2": "combo",
        "gateSource": "mod",
        "opening": "50",
        "gateLevel": "48",
        "attack": "584",
        "hold": "871",
        "decay": "492",
        "randomMode1": "uniform",
        "randomMode2": "uniform",
        "randomLevel1": "100",
        "randomLevel2": "100",
        "delayTime": "299",
        "delayFeedback": "47",
        "delayMix": "36",
        "reverb": "58",
        "volume": "80",
        "octave": "3",
        "arp-rate": "1.5",
        "arp-pattern": "random",
        "arp-mode": "random",
        "portamento": "0"
      },
      "routes": [
        "step:pitch",
        "stepB:pitch",
        "stepB:filter",
        "noise:pitch",
        "lfo:attack",
        "random:period",
        "random:modIndex",
        "random:decay",
        "random2:timbre",
        "random2:modPitch"
      ],
      "steps": [
        {
          "value": "1.79",
          "enabled": true
        },
        {
          "value": "4.5",
          "enabled": true
        },
        {
          "value": "4.88",
          "enabled": true
        },
        {
          "value": "4.02",
          "enabled": true
        },
        {
          "value": "4.99",
          "enabled": true
        }
      ],
      "stepsB": [
        {
          "value": "3.85",
          "enabled": true
        },
        {
          "value": "4.83",
          "enabled": true
        },
        {
          "value": "5.55",
          "enabled": true
        },
        {
          "value": "4.66",
          "enabled": true
        },
        {
          "value": "5.91",
          "enabled": true
        }
      ]
    }
  })]
]);
for (const [id, patch] of developerPatches) {
  appendPatchOption(get('developer-patches'), id, patch);
}
