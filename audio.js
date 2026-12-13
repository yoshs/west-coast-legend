'use strict';

const pitchFrequency = midi => 440 * 2 ** ((midi - 69) / 12);
const hzLabel = hz => Number(hz.toPrecision(4)) + ' Hz';
function modRate() {
  const marks = get('range').value === 'low' ? [0.17, 0.55, 1.7, 5.5, 17, 55] : [55, 110, 220, 440, 880, 1760];
  const position = value('rate') / 200;
  const index = Math.min(4, Math.floor(position));
  const lower = marks[index];
  return lower * (marks[index + 1] / lower) ** (position - index);
}

let audio, master;
const voices = new Map();
const activeNotes = new Set();
const effectParameters = new Map();
const effectValues = {
  reverb: () => value('reverb') / 100 * 1.25,
  delayMix: () => value('delayMix') / 100,
  delayTime: () => value('delayTime') / 1000,
  delayFeedback: () => value('delayFeedback') / 100
};

function createAudioGraph(audio, destination = audio.destination) {
  const master = audio.createGain();
  master.gain.value = value('volume') / 100 * 0.28;
  const output = audio.createGain();
  master.connect(output);
  if (destination) output.connect(destination);
  const reverb = audio.createConvolver();
  const impulse = audio.createBuffer(2, audio.sampleRate * 6, audio.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const samples = impulse.getChannelData(channel);
    const onset = Math.floor(audio.sampleRate * (channel === 0 ? 0.019 : 0.027));
    let diffuse = 0;
    for (let i = onset; i < samples.length; i++) {
      const position = (i - onset) / (samples.length - onset);
      diffuse = 0.38 * diffuse + 0.62 * (Math.random() * 2 - 1);
      samples[i] = diffuse * Math.min(1, position * 95) * (1 - position) ** 3;
    }
  }
  reverb.buffer = impulse;
  const reverbMix = audio.createGain();
  master.connect(reverb).connect(reverbMix).connect(output);

  const delay = audio.createDelay(1.5);
  const feedback = audio.createGain();
  const damp = audio.createBiquadFilter();
  damp.type = 'lowpass';
  damp.frequency.value = 3600;
  const delayMix = audio.createGain();
  master.connect(delay).connect(delayMix).connect(output);
  delay.connect(damp).connect(feedback).connect(delay);

  const effectParameters = new Map();
  effectParameters.set('reverb', reverbMix.gain);
  effectParameters.set('delayMix', delayMix.gain);
  effectParameters.set('delayTime', delay.delayTime);
  effectParameters.set('delayFeedback', feedback.gain);
  for (const [id, param] of effectParameters) param.value = effectValues[id]();
  return {audio, master, effectParameters, output, envelopes: []};
}

let liveGraph;
async function enableAudio(rebuild = false) {
  if (rebuild || !audio || audio.state === 'closed') {
    const previous = audio;
    const context = new AudioContext();
    const graph = createAudioGraph(context);
    if (previous) {
      for (const voice of voices.keys()) voice.stop();
      voices.clear();
      activeNotes.clear();
      liveGraph.output.disconnect();
      if (previous.state !== 'closed') previous.close().catch(() => {});
    }
    audio = context;
    liveGraph = graph;
    master = graph.master;
    for (const [id, param] of graph.effectParameters) effectParameters.set(id, param);
    context.addEventListener('statechange', () => {
      if (audio === context) audioStateChanged();
    });
  }
  if (audio.state !== 'running') await audio.resume();
}

function connected(source, destination) {
  return patches.get(source + ':' + destination)?.checked ?? false;
}

function fillNoise(samples, color, bits, seed) {
  let pulses = seed || 1;
  let pinkFast = 0, pinkMid = 0, pinkSlow = 0, brown = 0;
  const levels = Math.max(2, Math.round(2 ** bits));
  const clockDivide = 2 ** Math.floor((16 - bits) / 2.5);
  for (let i = 0; i < samples.length; i += clockDivide) {
    let word = 0;
    for (let bit = 0; bit < 16; bit++) {
      word = (word << 1) | (pulses & 1);
      pulses = (pulses >>> 1) ^ (-(pulses & 1) & 0x80200003);
    }
    const white = word / 32767.5 - 1;
    pinkFast = 0.95 * pinkFast + 0.05 * white;
    pinkMid = 0.985 * pinkMid + 0.015 * white;
    pinkSlow = 0.997 * pinkSlow + 0.003 * white;
    brown = 0.997 * brown + 0.017 * white;
    const filtered = color === 'pink' ? 0.3 * white + 1.1 * pinkFast + 1.2 * pinkMid + 1.2 * pinkSlow :
      color === 'brown' ? brown : white;
    const scaled = Math.max(-1, Math.min(1, filtered));
    // Discard low-order bits and hold each word for the divided pulse clock.
    const wordLevel = Math.min(levels - 1, Math.floor((scaled + 1) * levels / 2));
    let sample = 2 * wordLevel / (levels - 1) - 1;
    if (bits < 1 && (pulses >>> 0) / 0x100000000 >= bits) sample = 0;
    samples.fill(sample, i, Math.min(samples.length, i + clockDivide));
  }
}

function noiseBuffer(graph) {
  const color = get('noiseColor').value;
  const bits = Math.max(0.01, Math.min(16, value('noiseBits') || 16));
  const key = color + ':' + bits;
  if (graph.noiseKey !== key) {
    const buffer = graph.audio.createBuffer(1, graph.audio.sampleRate * 2, graph.audio.sampleRate);
    fillNoise(buffer.getChannelData(0), color, bits, Math.floor(Math.random() * 0x100000000));
    graph.noiseKey = key;
    graph.noiseBuffer = buffer;
  }
  return graph.noiseBuffer;
}

const noiseAudioDestinations = new Set(['pitch', 'gate', 'gate2', 'timbre', 'filter', 'modIndex', 'modPitch']);

const markovLevels = [-1, -0.5, 0, 0.5, 1];
const markovTransitions = [
  [0.55, 0.34, 0.08, 0.02, 0.01],
  [0.20, 0.47, 0.23, 0.08, 0.02],
  [0.05, 0.24, 0.42, 0.24, 0.05],
  [0.02, 0.08, 0.23, 0.47, 0.20],
  [0.01, 0.02, 0.08, 0.34, 0.55]
];

function createRandomVoltageState() {
  return Array.from({length: 2}, () => ({mode: '', markov: 2, walk: 0}));
}

const liveRandomVoltages = createRandomVoltageState();

function nextRandomVoltage(mode, state, random = Math.random) {
  if (state.mode !== mode) {
    state.mode = mode;
    state.markov = 2;
    state.walk = 0;
  }
  const draw = random();
  if (mode === 'gaussian') {
    const radius = Math.sqrt(-2 * Math.log(Math.max(Number.MIN_VALUE, 1 - draw)));
    return Math.max(-1, Math.min(1, 0.32 * radius * Math.cos(2 * Math.PI * random())));
  }
  if (mode === 'markov') {
    let bound = 0;
    for (const [next, chance] of markovTransitions[state.markov].entries()) {
      bound += chance;
      if (draw < bound || next === markovLevels.length - 1) {
        state.markov = next;
        break;
      }
    }
    return markovLevels[state.markov];
  }
  if (mode === 'walk') {
    const proposed = state.walk + (draw * 2 - 1) * 0.24;
    state.walk = proposed > 1 ? 2 - proposed : proposed < -1 ? -2 - proposed : proposed;
    return state.walk;
  }
  return draw * 2 - 1;
}

function sampleModOscillator(time) {
  const phase = (time * modRate()) % 1;
  switch (get('modWave').value) {
    case 'triangle': return phase < 0.25 ? 4 * phase : phase < 0.75 ? 2 - 4 * phase : 4 * phase - 4;
    case 'sawtooth': return 2 * (phase - Math.round(phase));
    case 'square': return phase < 0.5 ? 1 : -1;
    default: return Math.sin(phase * 2 * Math.PI);
  }
}

function sampleEnvelope(envelopes, time) {
  let previous;
  for (const envelope of envelopes) {
    if (envelope.start < time - 0.000001 && (!previous || envelope.start >= previous.start)) previous = envelope;
  }
  if (!previous || time >= previous.end) return 0;
  if (time < previous.peak) return (time - previous.start) / (previous.peak - previous.start);
  if (time <= previous.release) return 1;
  return (previous.end - time) / (previous.end - previous.release);
}

function rememberEnvelope(envelopes, envelope) {
  envelopes.push(envelope);
  if (envelopes.length > 256) envelopes.shift();
}

function controlEvent(voltage, voltageB, randomState = liveRandomVoltages, time = audio?.currentTime ?? 0, useLinkedCV = true, previousEnvelope = sampleEnvelope(liveGraph?.envelopes ?? [], time)) {
  const offsetFor = (signals, dest) => Object.entries(signals).reduce((sum, [source, amount]) =>
    sum + (connected(source, dest) ? amount : 0), 0);
  const raw = {step: ((voltage ?? value('stageZero')) - value('stageZero')) / 1.2,
    stepB: ((voltageB ?? value('stageZeroB')) - value('stageZeroB')) / 1.2,
    random: nextRandomVoltage(get('randomMode1').value, randomState[0]),
    random2: nextRandomVoltage(get('randomMode2').value, randomState[1])};
  const noisePhase = Math.random();
  const stageZeroMod = voltage === undefined && voltageB === undefined ? 0 : sampleModOscillator(time);
  raw.inverted = -raw.step;
  raw.invertedB = -raw.stepB;
  function currentOffset(dest, linkedTime = time) {
    const noiseNeeded = (!noiseAudioDestinations.has(dest) && connected('noise', dest)) ||
      connected('noise', 'zeroA') || connected('noise', 'zeroB');
    const samples = noiseNeeded && liveGraph ? noiseBuffer(liveGraph).getChannelData(0) : null;
    const noise = samples ? samples[Math.floor(noisePhase * samples.length)] : 0;
    const cv = {...raw, keyCV: keyboardPitchCV, noise,
      random: raw.random * value('randomLevel1') / 100,
      random2: raw.random2 * value('randomLevel2') / 100};
    const linkedOffset = input => useLinkedCV ? clockLinkOffset(input, linkedTime) : 0;
    const effectiveZero = (id, input) => Math.max(0, Math.min(10,
      value(id) + 1.2 * (offsetFor(cv, input) + linkedOffset(input) +
        (connected('lfo', input) ? stageZeroMod : 0) +
        previousEnvelope * (Number(connected('env', input)) - Number(connected('invEnv', input))))));
    const scaleA = dest === 'pitch' ? value('stageScale') / 10 : 1;
    const scaleB = dest === 'pitch' ? value('stageScaleB') / 10 : 1;
    const step = voltage === undefined ? 0 : (voltage - effectiveZero('stageZero', 'zeroA')) / 1.2 * scaleA;
    const stepB = voltageB === undefined ? 0 : (voltageB - effectiveZero('stageZeroB', 'zeroB')) / 1.2 * scaleB;
    return linkedOffset(dest) + offsetFor({...cv, step, stepB, inverted: -step, invertedB: -stepB,
      noise: noiseAudioDestinations.has(dest) ? 0 : noise}, dest);
  }
  return {
    noisePhase,
    offset: currentOffset,
    get period() {
      return Math.max(0.002, Math.min(10, value('period') / 1000 * 2 ** (2 * currentOffset('period'))));
    }
  };
}

const timbreCurves = new Map();

function timbreCurve(type) {
  if (timbreCurves.has(type)) return timbreCurves.get(type);
  const curve = Float32Array.from({length: 1025}, (_, i) => {
    const input = i / 512 - 1;
    const folded = 2 / Math.PI * Math.asin(Math.sin(input * 5.5));
    if (type === 'fold') return folded;
    const level = Math.min(1, Math.max(0, (Math.abs(input) - 0.18) / 0.5));
    const normalized = Math.max(-1, Math.min(1, input / 0.83));
    let shaped;
    switch (type) {
      case 'triangle': shaped = 2 / Math.PI * Math.asin(normalized); break;
      case 'square': shaped = Math.tanh(7 * normalized); break;
      case 'spike':
        shaped = Math.sign(normalized) * Math.max(0, (Math.abs(normalized) - 0.55) / 0.45) ** 2;
        break;
      default: return folded;
    }
    return folded + level * (shaped - folded);
  });
  timbreCurves.set(type, curve);
  return curve;
}

function noteEnvelope(time, offset, sampleRate, held) {
  const rate = Math.min(sampleRate * 0.24, modRate() * 2 ** offset('modPitch'));
  function modulatedTime(destination, min, max) {
    const shape = connected('pulse', destination) ? 0.5 : connected('env', destination) ? 0.75 :
      connected('lfo', destination) ? Math.sin(time * rate * 2 * Math.PI) : 0;
    return Math.max(min, Math.min(max, value(destination) / 1000 * 2 ** (offset(destination) + shape - (connected('invEnv', destination) ? 0.75 : 0))));
  }
  const attack = held?.refresh ? 0.024 : modulatedTime('attack', 0.002, 2);
  const peak = time + attack;
  const release = peak + value('hold') / 1000;
  const end = release + modulatedTime('decay', 0, 4);
  return {start: time, rate, peak, release, end};
}

function sound(time, event, key = value('base'), owner = 'manual', graph = liveGraph, glide, held = null) {
  const live = graph === liveGraph;
  if (live && activeNotes.size >= 32 && !held?.refresh) return;
  const sustain = Boolean(held);
  const {audio, master} = graph;
  const {period} = event;
  const offset = destination => event.offset(destination, held?.refresh ? time : undefined);
  const clamp = level => Math.max(0, Math.min(1, level));
  const opening = clamp(value('opening') / 100 + offset('gate') * 0.35);
  const {rate, peak, release, end} = noteEnvelope(time, offset, audio.sampleRate, held);
  const envelope = held?.envelope ?? {start: time, peak, release: sustain ? Infinity : release,
    end: sustain ? Infinity : end, owner};
  if (live && !held?.refresh) rememberEnvelope(graph.envelopes, envelope);
  const osc = audio.createOscillator();
  const mod = audio.createOscillator();
  const fold = audio.createWaveShaper();
  const drive = audio.createGain();
  const modulation = audio.createGain();
  const nodes = [osc, mod, fold, drive, modulation];
  const generators = [osc, mod];
  const heldOutput = sustain ? audio.createGain() : null;
  if (heldOutput) {
    heldOutput.gain.value = 0.45;
    heldOutput.connect(master);
    nodes.push(heldOutput);
  }

  osc.type = get('wave').value;
  osc.frequency.value = Math.min(audio.sampleRate * 0.24, pitchFrequency(key + 12 * offset('pitch')));
  if (glide) {
    const target = osc.frequency.value;
    const start = Math.min(audio.sampleRate * 0.24, pitchFrequency(glide.from + 12 * offset('pitch')));
    osc.frequency.setValueAtTime(start, time);
    osc.frequency.exponentialRampToValueAtTime(target, time + glide.seconds);
  }
  mod.type = get('modWave').value;
  mod.frequency.value = rate;

  let noise;
  function voiceNoise() {
    if (!noise) {
      noise = audio.createBufferSource();
      noise.buffer = noiseBuffer(graph);
      noise.loop = true;
      generators.push(noise);
      nodes.push(noise);
    }
    return noise;
  }

  function controlShape(source, destination, param, depth) {
    if (!connected(source, destination)) return;
    const scale = audio.createGain();
    scale.gain.value = depth;
    scale.connect(param);
    nodes.push(scale);
    if (source === 'noise') {
      voiceNoise().connect(scale);
      return;
    }
    if (source === 'lfo') {
      mod.connect(scale);
      return;
    }
    const shape = audio.createConstantSource();
    if (source === 'pulse') {
      shape.offset.setValueAtTime(1, time);
      shape.offset.linearRampToValueAtTime(0, time + period);
    } else {
      shape.offset.setValueAtTime(0, time);
      shape.offset.linearRampToValueAtTime(1, peak);
      if (!sustain) {
        shape.offset.setValueAtTime(1, release);
        shape.offset.linearRampToValueAtTime(0, end);
      }
    }
    shape.connect(scale);
    nodes.push(shape);
    generators.push(shape);
  }

  const depths = [
    ['pitch', osc.detune, 150, 900],
    ['timbre', drive.gain, 0.7, 0.7]
  ];
  for (const [destination, param, lfoDepth, depth] of depths) {
    controlShape('lfo', destination, param, lfoDepth);
    controlShape('noise', destination, param, lfoDepth * 0.65);
    controlShape('pulse', destination, param, depth);
    controlShape('env', destination, param, depth);
  }
  controlShape('invEnv', 'pitch', osc.detune, -900);
  controlShape('invEnv', 'modPitch', mod.detune, -1200);
  controlShape('noise', 'modPitch', mod.detune, 450);
  controlShape('pulse', 'modPitch', mod.detune, 1200);
  controlShape('env', 'modPitch', mod.detune, 1200);
  if (connected('lfo', 'modPitch')) {
    mod.frequency.value *= 2 ** (Math.sin(time * rate * 2 * Math.PI) * 0.5);
  }

  drive.gain.value = 0.18 + 0.65 * clamp(value('timbre') / 100 + offset('timbre') * 0.5);
  controlShape('invEnv', 'timbre', drive.gain, -0.35);
  fold.curve = timbreCurve(get('timbreType').value);
  fold.oversample = '2x';
  osc.connect(drive).connect(fold).connect(modulation);
  const index = clamp(value('index') / 100 + 0.35 * offset('modIndex'));
  if (get('modMode').value !== 'off') {
    const amount = audio.createGain();
    nodes.push(amount);
    mod.connect(amount);
    if (get('modMode').value === 'fm') {
      amount.gain.value = osc.frequency.value * index * 2;
      const depth = osc.frequency.value;
      for (const source of ['lfo', 'pulse', 'env', 'noise']) controlShape(source, 'modIndex', amount.gain, depth);
      controlShape('invEnv', 'modIndex', amount.gain, -depth);
      amount.connect(osc.frequency);
    } else {
      modulation.gain.value = 1 - index;
      amount.gain.value = index;
      for (const source of ['lfo', 'pulse', 'env', 'noise']) {
        controlShape(source, 'modIndex', amount.gain, 0.35);
        controlShape(source, 'modIndex', modulation.gain, -0.35);
      }
      controlShape('invEnv', 'modIndex', amount.gain, -0.35);
      controlShape('invEnv', 'modIndex', modulation.gain, 0.35);
      amount.connect(modulation.gain);
    }
  }

  function gate(input, mode, level, destination) {
    const filter = audio.createBiquadFilter();
    const amp = audio.createGain();
    const levelMod = audio.createGain();
    nodes.push(filter, amp, levelMod);
    filter.type = mode === 'vca' ? 'allpass' : 'lowpass';
    const gateEnvelope = connected('env', destination);
    const cutoff = Math.max(50, Math.min(12000, 140 * 46 ** Math.min(1, level + (gateEnvelope ? 0.45 : 0)) * 4 ** offset('filter')));
    const gain = mode === 'lowpass' ? (level > 0 || gateEnvelope ? 0.7 : 0)
      : Math.min(1, level + (gateEnvelope ? 0.65 : 0)) * 0.85;
    filter.frequency.setValueAtTime(140, time);
    filter.frequency.exponentialRampToValueAtTime(cutoff, peak);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(gain, peak);
    if (!sustain) {
      filter.frequency.setValueAtTime(cutoff, release);
      filter.frequency.exponentialRampToValueAtTime(90, end);
      amp.gain.setValueAtTime(gain, release);
      amp.gain.linearRampToValueAtTime(0, end);
    }
    for (const source of ['lfo', 'pulse', 'env', 'noise']) {
      if (source !== 'env') controlShape(source, destination, levelMod.gain, 0.35);
      if (mode !== 'vca') controlShape(source, 'filter', filter.detune, 1000);
    }
    controlShape('invEnv', destination, levelMod.gain, -0.35);
    if (mode !== 'vca') controlShape('invEnv', 'filter', filter.detune, -1000);
    input.connect(filter).connect(amp).connect(levelMod).connect(heldOutput || master);
  }

  gate(modulation, get('gate1').value, opening, 'gate');
  const gate2 = value('gateLevel') / 100;
  const source = get('gateSource').value;
  const second = source === 'noise' ? voiceNoise() : source === 'complex' ? modulation : mod;
  gate(second, get('gate2').value, clamp(gate2 + offset('gate2') * 0.35), 'gate2');

  for (const generator of generators) {
    if (live) {
      voices.set(generator, owner);
      generator.onended = () => voices.delete(generator);
    }
    graph.trackSource?.(generator);
    if (generator === noise) generator.start(time, event.noisePhase * noise.buffer.duration);
    else generator.start(time);
    if (!sustain) generator.stop(end + 0.012);
  }
  if (live) {
    activeNotes.add(osc);
    osc.onended = () => {
      activeNotes.delete(osc);
      voices.delete(osc);
      for (const node of nodes) node.disconnect();
    };
  }

  if (!heldOutput) return;
  return {
    event,
    graph,
    envelope,
    release(fadeTime = 0.09, keepEnvelope = false) {
      if (liveGraph !== graph || !activeNotes.delete(osc)) return;
      const now = audio.currentTime;
      if (!keepEnvelope) {
        envelope.release = Math.max(now, envelope.peak);
        envelope.end = envelope.release + fadeTime;
      }
      heldOutput.gain.setTargetAtTime(0, now, fadeTime / 5);
      for (const generator of generators) generator.stop(now + fadeTime);
    }
  };
}

function stopSequenceVoices(owner) {
  if (liveGraph) liveGraph.envelopes = liveGraph.envelopes.filter(envelope => envelope.owner !== owner);
  for (const [voice, origin] of voices) {
    if (origin === owner) voice.stop();
  }
}
 
function updateAudioControl(id) {
  const effectParam = effectParameters.get(id);
  if (effectParam) effectParam.setTargetAtTime(effectValues[id](), audio.currentTime, 0.035);
  if (master && id === 'volume') {
    master.gain.setTargetAtTime(value('volume') / 100 * 0.28, audio.currentTime, 0.015);
  }
}
