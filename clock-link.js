'use strict';

const linkRole = get('clock-link-role');
const linkStatus = get('clock-link-status');
const linkChannel = typeof BroadcastChannel === 'function'
  ? new BroadcastChannel('west-coast-legend.clock.v2') : null;
const linkSender = globalThis.crypto?.randomUUID?.() ?? String(Math.random());
const linkCV = {A: [], B: []};
const clockSources = ['A', 'B', 'pulser'];
const pulseColors = ['#65c5ff', '#3da98c', '#f6d251'];
const lastPulse = {A: -Infinity, B: -Infinity};
let linkMaster;
let linkMasterSeen = 0;
let nextPulserTick;
let pulserLinkTimer;

const linkNow = () => performance.timeOrigin + performance.now();
const linkTime = time => linkNow() + (time - audio.currentTime) * 1000;

function makeClockPatchField(id, sources, destinations, canConnect, onChange) {
  const sourceJacks = new Map();
  const destinationJacks = new Map();
  const routes = new Set();
  const cableList = get(id + '-cables');
  const hint = get(id + '-hint');
  let selected = null;

  const connections = () => [...routes].map(route => route.split(':'));
  const draw = () => drawCables(get(id + '-canvas'), connections().map(([source, destination]) =>
    [sourceJacks.get(source), destinationJacks.get(destination)]));

  function refresh() {
    const pairs = connections();
    for (const [key, jack] of sourceJacks) {
      jack.button.setAttribute('aria-pressed', String(key === selected));
      jack.button.classList.toggle('is-patched', pairs.some(([source]) => source === key));
    }
    for (const [key, jack] of destinationJacks) {
      jack.button.classList.toggle('is-patched', pairs.some(([, destination]) => destination === key));
    }
    cableList.replaceChildren();
    for (const [source, destination] of pairs) {
      const from = sourceJacks.get(source);
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = from.label + ' → ' + destinationJacks.get(destination).label;
      button.setAttribute('aria-label', 'Remove ' + button.textContent);
      button.style.setProperty('--cable', from.color);
      button.onclick = () => {
        toggle(source, destination);
        from.button.focus();
      };
      cableList.append(button);
    }
    draw();
  }

  function toggle(source, destination) {
    const route = source + ':' + destination;
    const removed = routes.delete(route);
    if (!removed) routes.add(route);
    hint.textContent = sourceJacks.get(source).label + ' → ' + destinationJacks.get(destination).label +
      (removed ? ' disconnected.' : ' connected.');
    refresh();
    onChange?.();
  }

  for (const [key, label, color] of sources) {
    const jack = makeJack(id + '-sources', label, '', color, true, () => {
      selected = selected === key ? null : key;
      hint.textContent = selected ? label + ' selected. Choose an input.' : 'Choose an output, then an input.';
      refresh();
    });
    sourceJacks.set(key, {...jack, label, color});
  }
  for (const [key, label] of destinations) {
    const jack = makeJack(id + '-destinations', label, '', '#a9bbcf', false, () => {
      if (!selected || !canConnect(selected, key)) {
        hint.textContent = 'Choose a compatible output first.';
        return;
      }
      toggle(selected, key);
    });
    destinationJacks.set(key, {...jack, label});
  }
  new ResizeObserver(draw).observe(get(id + '-field'));
  refresh();
  return {has: (source, destination) => routes.has(source + ':' + destination)};
}

const syncOut = makeClockPatchField('sync-out', [
  ['A', 'A Clock', pulseColors[0]], ['B', 'B Clock', pulseColors[1]],
  ['pulser', 'Pulser', pulseColors[2]], ['cvA', 'A CV', '#71d3f3'], ['cvB', 'B CV', '#a4de9c']
], [['clock', 'Clock Out'], ['cv', 'CV Out']],
(source, target) => (target === 'cv') === source.startsWith('cv'), updatePulserLink);

const syncIn = makeClockPatchField('sync-in', [
  ['A', 'Remote A', pulseColors[0]], ['B', 'Remote B', pulseColors[1]],
  ['pulser', 'Remote Pulser', pulseColors[2]]
], [['A', 'Sequencer A'], ['B', 'Sequencer B']], () => true);

const syncCVIn = makeClockPatchField('sync-cv-in', [
  ['A', 'Remote CV A', '#71d3f3'], ['B', 'Remote CV B', '#a4de9c']
], [['pitch', 'Complex Pitch'], ['modPitch', 'Mod Frequency'], ['zeroA', 'Zero A'], ['zeroB', 'Zero B']], () => true,
() => scheduleHeldVoiceRefresh());

function clockLinkOffset(destination, time) {
  let voltage = 0;
  for (const bank of ['A', 'B']) {
    if (syncCVIn.has(bank, destination)) voltage += clockLinkVoltage(bank, time);
  }
  return voltage / 1.2;
}

function externalClockFor(bank) {
  return Boolean(linkChannel && linkRole.value === 'slave' && clockSources.some(source => syncIn.has(source, bank)));
}

function clockLinkVoltage(bank, time) {
  if (linkRole.value !== 'slave') return 0;
  const at = audio ? linkTime(time) : linkNow();
  const samples = linkCV[bank];
  for (let i = samples.length - 1; i >= 0; i--) {
    if (samples[i].at <= at + 2) return samples[i].voltage;
  }
  return 0;
}

function sendClockLink(source, time, voltage, pulser = false) {
  if (!linkChannel || linkRole.value !== 'master') return;
  const pulse = syncOut.has(source, 'clock');
  const cv = syncOut.has('cv' + source, 'cv') ? voltage : undefined;
  const at = linkTime(time);
  if (pulse || cv !== undefined) linkChannel.postMessage({sender: linkSender, source, at, pulse, cv});
  if (pulser && syncOut.has('pulser', 'clock')) {
    linkChannel.postMessage({sender: linkSender, source: 'pulser', at, pulse: true});
  }
}

function updatePulserLink() {
  if (pulserLinkTimer !== undefined) clearInterval(pulserLinkTimer);
  pulserLinkTimer = undefined;
  nextPulserTick = undefined;
  if (!linkChannel || linkRole.value !== 'master' || !syncOut.has('pulser', 'clock')) return;
  pulserLinkTimer = setInterval(() => {
    if (document.hidden || get('pulser').value !== 'loop' ||
        (running && !chained && get('clock').value === 'pulser')) {
      nextPulserTick = undefined;
      return;
    }
    const now = linkNow();
    if (nextPulserTick === undefined || nextPulserTick < now) nextPulserTick = now + 45;
    while (nextPulserTick <= now + 85) {
      linkChannel.postMessage({sender: linkSender, source: 'pulser', at: nextPulserTick, pulse: true});
      nextPulserTick += value('period');
    }
  }, 8);
}

function resetLinkInput() {
  for (const bank of ['A', 'B']) {
    linkCV[bank] = [];
    lastPulse[bank] = -Infinity;
  }
}

function updateClockLink() {
  resetLinkInput();
  linkMaster = undefined;
  linkMasterSeen = 0;
  updatePulserLink();
  linkStatus.textContent = !linkChannel ? 'Window sync is unavailable in this browser.' :
    linkRole.value === 'master' ? 'Master · only patched outputs are sent.' :
    linkRole.value === 'slave' ? 'Slave · press Run to arm the patched sequencers.' : 'Window sync is off.';
}

if (linkChannel) linkChannel.onmessage = ({data}) => {
  if (linkRole.value !== 'slave' || document.hidden || !data || !clockSources.includes(data.source) ||
      typeof data.sender !== 'string' || !Number.isFinite(data.at)) return;
  const now = linkNow();
  if (data.at < now - 75 || data.at > now + 1000) return;
  const validCV = data.source !== 'pulser' && Number.isFinite(data.cv) && data.cv >= 0 && data.cv <= 10;
  if (!validCV && data.pulse !== true) return;
  if (linkMaster && data.sender !== linkMaster && now - linkMasterSeen < 12000) return;
  if (linkMaster !== data.sender) resetLinkInput();
  linkMaster = data.sender;
  linkMasterSeen = now;
  if (validCV) {
    const samples = linkCV[data.source];
    samples.push({at: data.at, voltage: data.cv});
    samples.sort((left, right) => left.at - right.at);
    if (samples.length > 64) samples.shift();
    if (['pitch', 'modPitch', 'zeroA', 'zeroB'].some(input => syncCVIn.has(data.source, input))) {
      setTimeout(() => {
        if (linkRole.value === 'slave' && linkMaster === data.sender) scheduleHeldVoiceRefresh();
      }, Math.max(0, data.at - now));
    }
  }
  if (data.pulse !== true || !canSchedule()) return;
  for (const bank of ['A', 'B']) {
    if (!syncIn.has(data.source, bank)) continue;
    setTimeout(() => {
      if (linkMaster !== data.sender || linkRole.value !== 'slave' ||
          !syncIn.has(data.source, bank) || !canSchedule()) return;
      const remaining = (data.at - linkNow()) / 1000;
      if (remaining < -0.075 || data.at <= lastPulse[bank] + 1) return;
      lastPulse[bank] = data.at;
      receiveClockLink(bank, Math.max(audio.currentTime + 0.003, audio.currentTime + remaining));
    }, Math.max(4, data.at - now - 12));
  }
};

linkRole.addEventListener('change', updateClockLink);
updateClockLink();
