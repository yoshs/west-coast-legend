'use strict';

const get = id => document.getElementById(id);
const value = id => Number(get(id).value);
const noteName = midi => ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][midi % 12] + (Math.floor(midi / 12) - 1);
function createSteps(container, name, voltages) {
  return voltages.map((voltage, index) => {
    const box = document.createElement('div');
    box.className = 'step';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = index + 1;
    button.setAttribute('aria-label', name + ' stage ' + (index + 1));
    button.setAttribute('aria-pressed', 'true');
    button.onclick = () => button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') === 'false'));
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'fader';
    slider.min = 0;
    slider.max = 10;
    slider.step = 0.01;
    slider.value = voltage;
    slider.setAttribute('aria-label', name + ' stage ' + (index + 1) + ' Voltage');
    const output = document.createElement('output');
    const update = () => { output.value = Number(slider.value).toFixed(2) + ' V'; };
    slider.oninput = update;
    update();
    box.append(button, slider, output);
    get(container).append(box);
    return { box, button, slider };
  });
}
const steps = createSteps('steps', 'A', [0, 0.7, 0.3, 1.2, 0.5]);
const stepsB = createSteps('stepsB', 'B', [0, 0.3, 0.7, 1.0, 1.2]);
const destinations = [
  ['period', 'Pulser Period', 'Period'],
  ['pitch', 'Complex Pitch', 'Pitch'],
  ['timbre', 'Timbre'],
  ['modPitch', 'Mod Frequency', 'Mod Hz'],
  ['modIndex', 'Modulation Index', 'Index'],
  ['gate', 'Gate 1 Level', 'Gate 1'],
  ['gate2', 'Gate 2'],
  ['filter', 'Filter Cutoff', 'Cutoff'],
  ['attack', 'Attack', 'Atk'],
  ['decay', 'Decay', 'Dcy'],
  ['zeroA', 'Stage Zero A', 'Zero A'],
  ['zeroB', 'Stage Zero B', 'Zero B']
];
const sources = [
  ['step', 'Sequencer A', 'Seq A'],
  ['stepB', 'Sequencer B', 'Seq B'],
  ['inverted', 'Invert Seq CV A', 'Inv A'],
  ['invertedB', 'Invert Seq CV B', 'Inv B'],
  ['pulse', 'Pulser'],
  ['noise', 'Noise Generator', 'Noise'],
  ['lfo', 'Mod Oscillator', 'Mod Osc'],
  ['env', 'Envelope Generator', 'Env'],
  ['invEnv', 'Inverted Envelope', 'Inv EG'],
  ['random', 'Random Voltage 1', 'Rand 1'],
  ['random2', 'Random Voltage 2', 'Rand 2'],
  ['keyCV', 'Keyboard Pitch CV', 'Key CV'],
  ['linkCV', 'Clock Link CV A', 'Link CV A'],
  ['linkCVB', 'Clock Link CV B', 'Link CV B']
];
const patches = new Map();
const outputs = new Map();
const inputs = new Map();
const colors = ['#65c5ff', '#3da98c', '#70d6c1', '#92dab0', '#f6d251', '#e7a7eb', '#99a8ff', '#ff9f50', '#ffa99a', '#c0a3f4', '#e8d1ef', '#ffca96', '#71d3f3', '#a4de9c'];
const instructions = get('patch-hint').textContent;
let selectedOutput = null;

function makeJack(group, label, shortLabel, color, isOutput, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'jack';
  button.style.setProperty('--jack', color);
  button.setAttribute('aria-label', (isOutput ? 'Output: ' : 'Input: ') + label);
  if (isOutput) button.setAttribute('aria-pressed', 'false');
  const socket = document.createElement('span');
  socket.className = 'socket';
  socket.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.textContent = label;
  if (shortLabel) {
    const short = document.createElement('span');
    short.className = 'jack-label-mobile';
    short.textContent = shortLabel;
    const full = document.createElement('span');
    full.className = 'jack-label-full';
    full.textContent = label;
    text.replaceChildren(full, short);
  }
  if (isOutput) button.append(text, socket);
  else button.append(socket, text);
  button.onclick = action;
  get(group).append(button);
  return {button, socket};
}

function selectOutput(source) {
  selectedOutput = source === selectedOutput ? null : source;
  for (const [key, jack] of outputs) {
    jack.button.setAttribute('aria-pressed', String(key === selectedOutput));
  }
  get('patch-hint').textContent = selectedOutput
    ? outputs.get(selectedOutput).label + ' selected. Choose an input.'
    : instructions;
}

for (const [index, [source, label, shortLabel]] of sources.entries()) {
  const color = colors[index];
  outputs.set(source, {label, color, ...makeJack('outputs', label, shortLabel, color, true, () => selectOutput(source))});
  for (const [destination] of destinations) {
    const sampled = ['step', 'random', 'random2', 'inverted', 'invertedB', 'linkCV', 'linkCVB'].includes(source);
    const sampledCV = sampled || ['stepB', 'keyCV', 'noise', 'lfo'].includes(source);
    if (destination === 'period' && !sampled && source !== 'keyCV' && source !== 'noise') continue;
    if ((destination === 'zeroA' || destination === 'zeroB') && !sampledCV) continue;
    if (source === 'invEnv' && !['modIndex', 'timbre'].includes(destination)) continue;
    patches.set(source + ':' + destination, {checked: (source === 'step' || source === 'stepB') && destination === 'pitch'});
  }
}
for (const [destination, label, shortLabel] of destinations) {
  inputs.set(destination, {label, ...makeJack('inputs', label, shortLabel, '#a9bbcf', false, () => {
    if (!selectedOutput) {
      get('patch-hint').textContent = 'Choose an output first.';
      return;
    }
    const patch = patches.get(selectedOutput + ':' + destination);
    if (!patch) {
      get('patch-hint').textContent = 'Choose a compatible output for ' + label + '.';
      return;
    }
    patch.checked = !patch.checked;
    get('patch-hint').textContent = outputs.get(selectedOutput).label + ' → ' + label +
      (patch.checked ? ' connected.' : ' disconnected.');
    refreshPatches();
    scheduleHeldVoiceRefresh();
  })});
}

function drawCables(canvas, connections) {
  const bounds = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = bounds.width * scale;
  canvas.height = bounds.height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  for (const [jack, input] of connections) {
    const start = jack.socket.getBoundingClientRect();
    const end = input.socket.getBoundingClientRect();
    const x = start.left + start.width / 2 - bounds.left;
    const y = start.top + start.height / 2 - bounds.top;
    const toX = end.left + end.width / 2 - bounds.left;
    const toY = end.top + end.height / 2 - bounds.top;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x, y + 47, toX, toY - 47, toX, toY);
    ctx.strokeStyle = '#060c18';
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.strokeStyle = jack.color;
    ctx.lineWidth = 3.5;
    ctx.stroke();
  }
}

function drawMainCables() {
  const connections = [];
  for (const [key, patch] of patches) {
    if (!patch.checked) continue;
    const [source, destination] = key.split(':');
    connections.push([outputs.get(source), inputs.get(destination)]);
  }
  drawCables(get('cables'), connections);
}

function refreshPatches() {
  const list = get('patch-list');
  list.replaceChildren();
  const connectedOutputs = new Set();
  const connectedInputs = new Set();
  for (const [key, patch] of patches) {
    if (!patch.checked) continue;
    const [source, destination] = key.split(':');
    connectedOutputs.add(source);
    connectedInputs.add(destination);
    const output = outputs.get(source);
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = output.label + ' → ' + inputs.get(destination).label;
    button.setAttribute('aria-label', 'Remove ' + button.textContent);
    button.style.setProperty('--cable', output.color);
    button.onclick = () => {
      patch.checked = false;
      refreshPatches();
      scheduleHeldVoiceRefresh();
      outputs.get(source).button.focus();
    };
    list.append(button);
  }
  for (const [key, jack] of outputs) jack.button.classList.toggle('is-patched', connectedOutputs.has(key));
  for (const [key, jack] of inputs) jack.button.classList.toggle('is-patched', connectedInputs.has(key));
  drawMainCables();
}

new ResizeObserver(drawMainCables).observe(get('patchfield'));
refreshPatches();

get('range').onchange = () => get('rate').dispatchEvent(new Event('input'));

for (const input of document.querySelectorAll('label.control input')) {
  if (!['tempo', 'stageZero', 'delayTime', 'delayFeedback', 'tempoB', 'stageZeroB', 'stageScale', 'stageScaleB', 'portamento', 'arp-rate'].includes(input.id)) input.classList.add('fader');
  const output = input.parentElement.querySelector('output');
  const update = () => {
    output.value = input.id === 'rate' ? hzLabel(modRate()) : input.id === 'base' ? hzLabel(pitchFrequency(value('base'))) : input.value + (input.dataset.unit || '');
    updateAudioControl(input.id);
  };
  input.addEventListener('input', update);
  update();
}

const sliderReadout = get('slider-readout');
let sliderPointer = null;
let readoutTimeout;

function showSliderReadout(slider) {
  const label = slider.closest('label');
  const output = (label || slider.parentElement).querySelector('output');
  get('slider-caption').textContent = slider.getAttribute('aria-label') ||
    label?.firstChild?.textContent.trim() || 'Value';
  get('slider-value').textContent = output?.value || slider.value;
  sliderReadout.hidden = false;
}

function hideSliderReadout() {
  clearTimeout(readoutTimeout);
  sliderPointer = null;
  sliderReadout.hidden = true;
}

document.addEventListener('pointerdown', event => {
  if (!event.target.matches('input[type="range"]') || sliderPointer !== null) return;
  clearTimeout(readoutTimeout);
  sliderPointer = event.pointerId;
  showSliderReadout(event.target);
});

document.addEventListener('input', event => {
  if (!event.isTrusted || !event.target.matches('input[type="range"]')) return;
  showSliderReadout(event.target);
  if (sliderPointer === null) {
    clearTimeout(readoutTimeout);
    readoutTimeout = setTimeout(hideSliderReadout, 700);
  }
});

function finishSliderPointer(event) {
  if (event.pointerId === sliderPointer) hideSliderReadout();
}
window.addEventListener('pointerup', finishSliderPointer);
window.addEventListener('pointercancel', finishSliderPointer);
window.addEventListener('blur', hideSliderReadout);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hideSliderReadout();
});
