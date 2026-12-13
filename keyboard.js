'use strict';

const touchKeys = new Map();
const heldKeys = new Map();
const latchedKeys = new Set();
const sustainedKeys = new Map();
let latchEnabled = false;
let lastKeyboardNote;
let lastArpNote;
let arpTimer;

function refreshTouchKeys() {
  const sounding = latchEnabled ? latchedKeys : new Set(heldKeys.values());
  for (const [midi, button] of touchKeys) {
    const held = sounding.has(midi);
    button.classList.toggle('key-held', held);
    button.setAttribute('aria-pressed', String(held));
  }
}

let keyboardPitchCV = 0;
function playTouchNote(midi, sustain = false) {
  keyboardPitchCV = (midi - 48) / 12;
  if (destinations.some(([id]) => connected('keyCV', id))) scheduleHeldVoiceRefresh();
  const slope = value('portamento') / 10;
  const difference = Math.abs(midi - (lastKeyboardNote ?? midi));
  const glide = slope && difference ? {
    from: lastKeyboardNote,
    seconds: Math.max(0.003, slope ** 2 * 3 * difference / 12)
  } : undefined;
  lastKeyboardNote = midi;
  return playKey(midi, get('clock').value === 'keys', glide, sustain);
}

function stopSustainedKey(midi) {
  sustainedKeys.get(midi)?.release?.();
  sustainedKeys.delete(midi);
}

async function startSustainedKey(midi, fromKeyPress = false) {
  const pending = {graph: liveGraph};
  sustainedKeys.set(midi, pending);
  let voice;
  if (fromKeyPress) {
    const playing = playTouchNote(midi, true);
    pending.graph = liveGraph;
    voice = await playing;
  } else if (audio?.state === 'running') {
    voice = sound(audio.currentTime + 0.01, controlEvent(), midi, 'manual', liveGraph, undefined, {});
  }
  if (sustainedKeys.get(midi) !== pending) {
    voice?.release();
  } else if (voice) {
    sustainedKeys.set(midi, voice);
  } else {
    sustainedKeys.delete(midi);
    if (fromKeyPress) {
      latchedKeys.delete(midi);
      refreshTouchKeys();
    }
  }
}

let heldRefreshTimer;
function scheduleHeldVoiceRefresh() {
  if (!sustainedKeys.size || heldRefreshTimer !== undefined) return;
  heldRefreshTimer = setTimeout(() => {
    heldRefreshTimer = undefined;
    if (!canSchedule() || get('arp-mode').value !== 'off') return;
    const time = audio.currentTime + 0.003;
    for (const [midi, voice] of sustainedKeys) {
      if (!voice.event || voice.graph !== liveGraph) continue;
      const refreshed = sound(time, voice.event, midi, 'manual', liveGraph, undefined, {refresh: true, envelope: voice.envelope});
      if (!refreshed) continue;
      voice.release(0.05, true);
      sustainedKeys.set(midi, refreshed);
    }
  }, 45);
}

for (const id of [
  'wave', 'timbre', 'timbreType', 'range', 'rate', 'modWave', 'modMode', 'index',
  'gate1', 'gate2', 'gateSource', 'gateLevel', 'opening', 'period', 'noiseColor', 'noiseBits', 'stageZero', 'stageZeroB', 'stageScale', 'stageScaleB', 'randomLevel1', 'randomLevel2'
]) {
  get(id).addEventListener('input', scheduleHeldVoiceRefresh);
}

function restoreHeldKeyboardVoices() {
  const arpEnabled = get('arp-mode').value !== 'off';
  for (const [midi, voice] of sustainedKeys) {
    if (arpEnabled || !latchedKeys.has(midi) || voice.graph !== liveGraph) stopSustainedKey(midi);
  }
  if (!arpEnabled && audio?.state === 'running') {
    for (const midi of latchedKeys) {
      if (!sustainedKeys.has(midi)) startSustainedKey(midi);
    }
  }
}

function arpTick() {
  arpTimer = undefined;
  const mode = get('arp-mode').value;
  if (mode === 'off' || document.hidden) return;
  const notes = [...new Set(latchEnabled ? latchedKeys : heldKeys.values())].sort((a, b) => a - b);
  if (!notes.length) {
    lastArpNote = undefined;
    return;
  }
  const next = mode === 'random' ? notes[Math.floor(Math.random() * notes.length)] :
    notes.find(note => lastArpNote === undefined || note > lastArpNote) ?? notes[0];
  lastArpNote = next;
  playTouchNote(next);
  arpTimer = setTimeout(arpTick, 1000 / value('arp-rate'));
}

function updateArp() {
  if (get('arp-mode').value === 'off' || (latchEnabled ? !latchedKeys.size : !heldKeys.size) || document.hidden) {
    clearTimeout(arpTimer);
    arpTimer = undefined;
    lastArpNote = undefined;
    return;
  }
  if (arpTimer === undefined) arpTick();
}

function pressTouchKey(id, midi) {
  if (heldKeys.has(id)) return;
  const arpEnabled = get('arp-mode').value !== 'off';
  heldKeys.set(id, midi);
  if (latchEnabled) {
    if (latchedKeys.delete(midi)) {
      stopSustainedKey(midi);
    } else {
      latchedKeys.add(midi);
      if (!arpEnabled) startSustainedKey(midi, true);
    }
  } else if (!arpEnabled) {
    playTouchNote(midi);
  }
  refreshTouchKeys();
  updateArp();
}

function releaseTouchKey(id) {
  if (!heldKeys.delete(id)) return;
  refreshTouchKeys();
  updateArp();
}

function bindTouchKey(button, midi) {
  touchKeys.set(midi, button);
  button.setAttribute('aria-pressed', 'false');
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    button.setPointerCapture(event.pointerId);
    pressTouchKey(event.pointerId, midi);
  });
  const release = event => releaseTouchKey(event.pointerId);
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
  button.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    pressTouchKey('keyboard-' + midi, midi);
  });
  button.addEventListener('keyup', event => {
    if (event.key === 'Enter' || event.key === ' ') releaseTouchKey('keyboard-' + midi);
  });
  button.addEventListener('blur', () => releaseTouchKey('keyboard-' + midi));
  button.onclick = event => {
    if (event.detail !== 0) return;
    pressTouchKey('virtual-' + midi, midi);
    releaseTouchKey('virtual-' + midi);
  };
}

function setKeyboardHold(enabled) {
  latchEnabled = enabled;
  if (!enabled) {
    heldKeys.clear();
    latchedKeys.clear();
    for (const midi of sustainedKeys.keys()) stopSustainedKey(midi);
  }
  get('arp-hold').setAttribute('aria-pressed', String(enabled));
  refreshTouchKeys();
  updateArp();
}

function captureKeyboardHold() {
  return {enabled: latchEnabled, notes: [...latchedKeys]};
}

async function restoreKeyboardHold({enabled, notes}) {
  setKeyboardHold(enabled);
  if (!enabled || !notes.length) return '';
  for (const midi of notes) latchedKeys.add(midi);
  refreshTouchKeys();
  keyboardPitchCV = (notes.at(-1) - 48) / 12;
  try {
    await enableAudio();
    restoreHeldKeyboardVoices();
    updateArp();
    return '';
  } catch {
    offerRestore = true;
    audioStateChanged();
    return ' Press Resume Audio to hear the held notes.';
  }
}

get('arp-hold').onclick = () => setKeyboardHold(!latchEnabled);
const arpMode = get('arp-mode');
const arpPattern = get('arp-pattern');
const arpToggle = get('arp-toggle');
arpToggle.onclick = () => {
  arpMode.value = arpMode.value === 'off' ? arpPattern.value : 'off';
  arpMode.dispatchEvent(new Event('input'));
};
arpPattern.addEventListener('input', () => {
  if (arpMode.value !== 'off') {
    arpMode.value = arpPattern.value;
    arpMode.dispatchEvent(new Event('input'));
  }
});
arpMode.addEventListener('input', () => {
  const enabled = arpMode.value !== 'off';
  arpToggle.textContent = enabled ? 'Arpeggiation On' : 'Arpeggiation Off';
  arpToggle.setAttribute('aria-pressed', String(enabled));
  if (enabled) {
    arpPattern.value = arpMode.value;
  }
  restoreHeldKeyboardVoices();
  updateArp();
});
get('arp-rate').addEventListener('input', () => {
  if (arpTimer === undefined) return;
  clearTimeout(arpTimer);
  arpTimer = setTimeout(arpTick, 1000 / value('arp-rate'));
});

function releaseAllTouchKeys() {
  heldKeys.clear();
  refreshTouchKeys();
  updateArp();
}
window.addEventListener('blur', releaseAllTouchKeys);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) releaseAllTouchKeys();
  else updateArp();
});

get('octave').onchange = () => {
  get('keys').className = 'octave-' + get('octave').value;
};
let whiteKeys = 0;
for (let midi = 48; midi <= 72; midi++) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = noteName(midi);
  const sharp = button.textContent.includes('♯');
  if (sharp) button.classList.add('sharp');
  const octave = Math.min(4, Math.floor(midi / 12) - 1);
  button.classList.add('key-octave-' + octave);
  const column = whiteKeys * 4 + (sharp ? 0 : 1);
  button.style.setProperty('--column', column);
  button.style.setProperty('--octave-column', column - (octave - 3) * 28);
  if (!sharp) whiteKeys++;
  bindTouchKey(button, midi);
  get('keys').append(button);
}

