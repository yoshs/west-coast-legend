'use strict';

let timer, running = false, starting = false, nextTime, stepIndex;
let synced = false, chained = false, changingTransport = false;
let chainBank = 'A';
const sequencerB = {running: false, starting: false, nextTime: 0, index: 0, timer: null, markers: new Set()};
const markers = new Set();

function highlight(index) {
  steps.forEach((step, i) => step.box.classList.toggle('current', i === index));
}

function tempoInterval(bank) {
  return 30 / value(bank === 'A' ? 'tempo' : 'tempoB');
}

const liveStageVoltages = {};

function sendsGate(bank) {
  return get('gate-trigger' + bank).value === 'on';
}

for (const bank of ['A', 'B']) {
  const setting = get('gate-trigger' + bank);
  const toggle = get('gate-toggle' + bank);
  const state = get('gate-state' + bank);
  setting.addEventListener('input', () => {
    const enabled = sendsGate(bank);
    toggle.setAttribute('aria-pressed', String(enabled));
    state.textContent = enabled ? 'On' : 'Off';
  });
  toggle.onclick = () => {
    setting.value = sendsGate(bank) ? 'off' : 'on';
    setting.dispatchEvent(new Event('input'));
  };
}

function stageVoltage(bank, index) {
  return Number((bank === 'A' ? steps : stepsB)[index].slider.value);
}

function stageEvent(bank, index, randomState, voltages = liveStageVoltages, time, previousInvEnvelope) {
  const step = (bank === 'A' ? steps : stepsB)[index];
  voltages[bank] = stageVoltage(bank, index);
  return {
    enabled: sendsGate(bank) && step.button.getAttribute('aria-pressed') === 'true',
    event: controlEvent(
      bank === 'A' || !sendsGate('A') ? voltages.A : undefined,
      bank === 'B' || !sendsGate('B') ? voltages.B : undefined,
      randomState, time, voltages === liveStageVoltages, previousInvEnvelope
    )
  };
}

function advanceA(time, pulser = false) {
  const index = stepIndex % value('stages');
  if (synced && sequencerB.running && !externalClockFor('B') && !sendsGate('B')) {
    liveStageVoltages.B = stageVoltage('B', sequencerB.index % value('stagesB'));
  }
  const {enabled, event} = stageEvent('A', index, undefined, liveStageVoltages, time);
  if (enabled) sound(time, event, value('base'), 'A');
  if (synced && sequencerB.running && !externalClockFor('B')) advanceB(time);
  sendClockLink('A', time, liveStageVoltages.A, pulser);
  const marker = setTimeout(() => {
    markers.delete(marker);
    if (running) {
      if (chained) highlightB(-1);
      highlight(index);
    }
  }, Math.max(0, (time - audio.currentTime) * 1000));
  markers.add(marker);
  stepIndex = (index + 1) % value('stages');
  return event;
}

function advanceChain(time) {
  if (chainBank === 'A') {
    advanceA(time);
    if (stepIndex === 0) chainBank = 'B';
  } else {
    advanceB(time);
    if (sequencerB.index === 0) chainBank = 'A';
  }
}

function chainClockBank() {
  return chainBank === 'B' && externalClockFor('B') ? 'B' : 'A';
}

function receiveClockLink(bank, time) {
  if (chained) {
    if (running && bank === chainClockBank()) advanceChain(time);
  } else if (bank === 'A' && running) {
    advanceA(time);
  } else if (bank === 'B' && sequencerB.running) {
    advanceB(time);
  }
}

function schedule() {
  if (!canSchedule() || (!chained && externalClockFor('A'))) return;
  if (nextTime < audio.currentTime) nextTime = audio.currentTime + 0.02;
  const clock = get('clock').value;
  if (!chained && (clock === 'keys' || (clock === 'pulser' && get('pulser').value === 'once'))) return;
  while (nextTime < audio.currentTime + 0.085) {
    if (chained) {
      if (externalClockFor(chainClockBank())) return;
      const interval = tempoInterval(chainBank);
      advanceChain(nextTime);
      nextTime += interval;
    } else {
      const event = advanceA(nextTime, clock === 'pulser');
      nextTime += clock === 'pulser' ? event.period : tempoInterval('A');
    }
  }
}

async function toggleA() {
  if (running) {
    running = false;
    clearInterval(timer);
    for (const marker of markers) clearTimeout(marker);
    markers.clear();
    stopSequenceVoices('A');
    delete liveStageVoltages.A;
    highlight(-1);
    get('play').textContent = 'Run A';
    get('status').textContent = 'Stopped';
    audioStateChanged();
    return;
  }
  if (starting) return;
  starting = true;
  try {
    await enableAudio();
    running = true;
    stepIndex = 0;
    chainBank = 'A';
    nextTime = audio.currentTime + 0.035;
    schedule();
    timer = setInterval(schedule, 25);
    get('play').textContent = 'Stop A';
    get('status').textContent = 'Running';
  } catch (error) {
    running = false;
    get('status').textContent = 'Unable to start audio. ' + error.message;
  } finally {
    starting = false;
  }
}

function highlightB(index) {
  stepsB.forEach((step, i) => step.box.classList.toggle('current', i === index));
}

function advanceB(time) {
  const sequence = sequencerB;
  const index = sequence.index % value('stagesB');
  const {enabled, event} = stageEvent('B', index, undefined, liveStageVoltages, time);
  if (enabled) sound(time, event, value('base'), 'B');
  sendClockLink('B', time, liveStageVoltages.B);
  const marker = setTimeout(() => {
    sequence.markers.delete(marker);
    if (sequence.running) {
      if (chained) highlight(-1);
      highlightB(index);
    }
  }, (time - audio.currentTime) * 1000);
  sequence.markers.add(marker);
  sequence.index = (index + 1) % value('stagesB');
}

function scheduleB() {
  if (!canSchedule() || externalClockFor('B')) return;
  const sequence = sequencerB;
  if (sequence.nextTime < audio.currentTime) sequence.nextTime = audio.currentTime + 0.02;
  while (sequence.nextTime < audio.currentTime + 0.085) {
    advanceB(sequence.nextTime);
    sequence.nextTime += tempoInterval('B');
  }
}

async function toggleB() {
  const sequence = sequencerB;
  if (sequence.running) {
    sequence.running = false;
    clearInterval(sequence.timer);
    for (const marker of sequence.markers) clearTimeout(marker);
    sequence.markers.clear();
    stopSequenceVoices('B');
    delete liveStageVoltages.B;
    highlightB(-1);
    get('playB').textContent = 'Run B';
    get('statusB').textContent = 'Stopped';
    audioStateChanged();
    return;
  }
  if (sequence.starting) return;
  sequence.starting = true;
  try {
    await enableAudio();
    sequence.running = true;
    sequence.index = 0;
    sequence.nextTime = audio.currentTime + 0.035;
    if (!synced && !chained) {
      scheduleB();
      sequence.timer = setInterval(scheduleB, 25);
    }
    get('playB').textContent = 'Stop B';
    get('statusB').textContent = 'Running';
  } catch (error) {
    sequence.running = false;
    get('statusB').textContent = 'Unable to start audio. ' + error.message;
  } finally {
    sequence.starting = false;
  }
}

async function operateTransport(sequence) {
  if (changingTransport) return;
  changingTransport = true;
  try {
    if (!synced && !chained) {
      await (sequence === 'A' ? toggleA() : toggleB());
    } else if (running || sequencerB.running) {
      if (running) await toggleA();
      if (sequencerB.running) await toggleB();
    } else {
      await startSynced();
    }
  } finally {
    changingTransport = false;
  }
}

async function startSynced() {
  await toggleB();
  if (!sequencerB.running) return;
  await toggleA();
  if (!running) await toggleB();
}

get('play').onclick = () => operateTransport('A');
get('playB').onclick = () => operateTransport('B');
function currentClockMode() {
  return synced ? 'sync' : chained ? 'chain' : 'independent';
}

function changeClockMode(mode) {
  return setClockMode(mode === currentClockMode() ? 'independent' : mode);
}

async function setClockMode(mode) {
  if (changingTransport || mode === currentClockMode()) return;
  changingTransport = true;
  try {
    const wasRunningA = running;
    const wasRunningB = sequencerB.running;
    if (running) await toggleA();
    if (sequencerB.running) await toggleB();
    synced = mode === 'sync';
    chained = mode === 'chain';
    get('sync').setAttribute('aria-pressed', String(synced));
    get('chain').setAttribute('aria-pressed', String(chained));
    get('tempoB').disabled = synced;
    get('clock').disabled = chained;
    get('export-sequence').disabled = synced || chained;
    get('sync-status').textContent = chained ? 'A → B · each uses its own tempo' :
      synced ? 'Both follow A’s clock' : 'Independent clocks';
    if (synced || chained) {
      if (wasRunningA || wasRunningB) await startSynced();
    } else {
      await Promise.all([
        wasRunningA ? toggleA() : undefined,
        wasRunningB ? toggleB() : undefined
      ]);
    }
  } finally {
    changingTransport = false;
  }
}

get('sync').onclick = () => changeClockMode('sync');
get('chain').onclick = () => changeClockMode('chain');

async function playKey(key, advance, glide, sustain = false, fromPulser = false) {
  try {
    await enableAudio();
    advance = advance && !chained && !externalClockFor('A');
    const index = (stepIndex || 0) % value('stages');
    if (advance) liveStageVoltages.A = stageVoltage('A', index);
    const voltageA = advance || !sendsGate('A') ? liveStageVoltages.A : undefined;
    const voltageB = !sendsGate('B') ? liveStageVoltages.B : undefined;
    const time = audio.currentTime + 0.01;
    const stageEnabled = steps[index].button.getAttribute('aria-pressed') === 'true';
    const trigger = sustain || !advance ||
      (sendsGate('A') ? stageEnabled : !fromPulser);
    const release = trigger
      ? sound(time, controlEvent(voltageA, voltageB, undefined, time), key, 'manual', liveGraph, glide, sustain ? {} : null)
      : undefined;
    if (fromPulser) sendClockLink('pulser', time);
    if (advance) {
      sendClockLink('A', time, voltageA);
      if (synced && sequencerB.running && !externalClockFor('B')) advanceB(time);
      highlight(index);
      stepIndex = (index + 1) % value('stages');
    }
    return release;
  } catch (error) {
    get('status').textContent = 'Unable to start audio. ' + error.message;
  }
}

get('pulse').onclick = () => playKey(value('base'), get('clock').value === 'pulser', undefined, false, true);

const resumeButton = get('resume-audio');
let needsResume = false;
let inBackground = false;
let offerRestore = false;

function canSchedule() {
  return !inBackground && !document.hidden && audio?.state === 'running';
}

function pauseScheduling() {
  needsResume = true;
  for (const pending of [markers, sequencerB.markers]) {
    for (const marker of pending) clearTimeout(marker);
    pending.clear();
  }
  stopSequenceVoices('A');
  stopSequenceVoices('B');
}

function audioStateChanged() {
  const visible = !inBackground && !document.hidden;
  const playing = running || sequencerB.running;
  if (!canSchedule()) {
    if (playing && !needsResume) pauseScheduling();
    resumeButton.hidden = !visible || (!playing && !offerRestore);
    resumeButton.textContent = 'Resume Audio';
    return;
  }

  resumeButton.hidden = !offerRestore;
  resumeButton.textContent = 'Restore Audio';
  if (!needsResume) return;
  needsResume = false;
  restoreHeldKeyboardVoices();
  updateArp();
  nextTime = sequencerB.nextTime = audio.currentTime + 0.035;
  if (running) schedule();
  if (sequencerB.running && !synced && !chained) scheduleB();
}

function backgroundAudio() {
  if (inBackground) return;
  inBackground = true;
  if (audio) {
    offerRestore = true;
    pauseScheduling();
  }
  resumeButton.hidden = true;
}

async function recoverAudio() {
  if (document.hidden) return;
  const waking = inBackground;
  inBackground = false;
  if (!audio) return;
  // WebKit can keep reporting "running" after the device audio route goes silent.
  // Renew the output graph on foregrounding while preserving the transport counters.
  const rebuild = waking && !activeRecording;
  if (rebuild) {
    pauseScheduling();
    resumeButton.hidden = false;
  } else {
    audioStateChanged();
  }
  if (!rebuild && audio.state === 'running') return;
  try {
    const recovery = enableAudio(rebuild);
    audioStateChanged();
    await recovery;
    audioStateChanged();
  } catch {
    resumeButton.hidden = false;
  }
}

resumeButton.onclick = async () => {
  if (document.hidden) return;
  pauseScheduling();
  if (activeRecording) activeRecording.stop();
  try {
    // Use the tap to unlock a fresh context, including when the old one claimed to be running.
    const recovery = enableAudio(true);
    audioStateChanged();
    await recovery;
    const context = audio;
    const start = context.currentTime;
    if (context.state === 'running') {
      setTimeout(() => {
        if (audio !== context || document.hidden || inBackground) return;
        offerRestore = context.currentTime <= start;
        audioStateChanged();
      }, 250);
    }
    audioStateChanged();
  } catch {
    resumeButton.hidden = false;
  }
};

document.addEventListener('visibilitychange', () => {
  if (document.hidden) backgroundAudio();
  else recoverAudio();
});
window.addEventListener('pagehide', backgroundAudio);
window.addEventListener('pageshow', recoverAudio);
window.addEventListener('focus', recoverAudio);

document.addEventListener('freeze', backgroundAudio);
document.addEventListener('resume', recoverAudio);
