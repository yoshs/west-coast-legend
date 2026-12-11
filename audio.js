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
  const noise = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
  const samples = noise.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  return {audio, master, noise, effectParameters, output};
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

function controlEvent(voltage, voltageB) {
  const stage = ((voltage ?? value('stageZero')) - value('stageZero')) / 1.2;
  const stageB = ((voltageB ?? value('stageZeroB')) - value('stageZeroB')) / 1.2;
  const signals = { step: stage, stepB: stageB, random: Math.random() * 2 - 1,
    random2: Math.random() * 2 - 1, inverted: -stage };
  const offset = destination => Object.entries(signals).reduce((sum, [source, amount]) =>
    sum + (connected(source, destination) ? amount : 0), 0);
  return {
    offset,
    get period() {
      return Math.max(0.002, Math.min(10, value('period') / 1000 * 2 ** (2 * offset('period'))));
    }
  };
}

function sound(time, event, key = value('base'), owner = 'manual', graph = liveGraph, glide, held = null) {
  const live = graph === liveGraph;
  if (live && activeNotes.size >= 32 && !held?.refresh) return;
  const sustain = Boolean(held);
  const {audio, master, noise} = graph;
  const {offset, period} = event;
  const clamp = level => Math.max(0, Math.min(1, level));
  const opening = clamp(value('opening') / 100 + offset('gate') * 0.35);
  const attack = held?.refresh ? 0.024 : value('attack') / 1000;
  const hold = value('hold') / 1000;
  const rate = Math.min(audio.sampleRate * 0.24, modRate() * 2 ** offset('modPitch'));
  const decayLfo = connected('pulse', 'decay') ? 0.5 : connected('env', 'decay') ? 0.75 : connected('lfo', 'decay') ? Math.sin(time * rate * 2 * Math.PI) : 0;
  const decay = Math.min(4, value('decay') / 1000 * 2 ** (offset('decay') + decayLfo));
  const peak = time + attack;
  const release = peak + hold;
  const end = release + decay;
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

  function controlShape(source, destination, param, depth) {
    if (!connected(source, destination)) return;
    const scale = audio.createGain();
    scale.gain.value = depth;
    scale.connect(param);
    nodes.push(scale);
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
    controlShape('pulse', destination, param, depth);
    controlShape('env', destination, param, depth);
  }
  controlShape('pulse', 'modPitch', mod.detune, 1200);
  controlShape('env', 'modPitch', mod.detune, 1200);
  if (connected('lfo', 'modPitch')) {
    mod.frequency.value *= 2 ** (Math.sin(time * rate * 2 * Math.PI) * 0.5);
  }

  drive.gain.value = 0.18 + 0.65 * clamp(value('timbre') / 100 + offset('timbre') * 0.5);
  controlShape('invEnv', 'timbre', drive.gain, -0.35);
  fold.curve = Float32Array.from({length: 1025}, (_, i) => {
    const x = (i / 512 - 1) * 5.5;
    return 2 / Math.PI * Math.asin(Math.sin(x));
  });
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
      for (const source of ['lfo', 'pulse', 'env']) controlShape(source, 'modIndex', amount.gain, depth);
      controlShape('invEnv', 'modIndex', amount.gain, -depth);
      amount.connect(osc.frequency);
    } else {
      modulation.gain.value = 1 - index;
      amount.gain.value = index;
      for (const source of ['lfo', 'pulse', 'env']) {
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
    for (const source of ['lfo', 'pulse', 'env']) {
      if (source !== 'env') controlShape(source, destination, levelMod.gain, 0.35);
      if (mode !== 'vca') controlShape(source, 'filter', filter.detune, 1000);
    }
    input.connect(filter).connect(amp).connect(levelMod).connect(heldOutput || master);
  }

  gate(modulation, get('gate1').value, opening, 'gate');
  const gate2 = value('gateLevel') / 100;
  const source = get('gateSource').value;
  let second = source === 'complex' ? modulation : mod;
  if (source === 'noise') {
    second = audio.createBufferSource();
    second.buffer = noise;
    second.loop = true;
    nodes.push(second);
    generators.push(second);
  }
  gate(second, get('gate2').value, clamp(gate2 + offset('gate2') * 0.35), 'gate2');

  for (const generator of generators) {
    if (live) {
      voices.set(generator, owner);
      generator.onended = () => voices.delete(generator);
    }
    graph.trackSource?.(generator);
    generator.start(time);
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
    release(fadeTime = 0.09) {
      if (liveGraph !== graph || !activeNotes.delete(osc)) return;
      const now = audio.currentTime;
      heldOutput.gain.setTargetAtTime(0, now, fadeTime / 5);
      for (const generator of generators) generator.stop(now + fadeTime);
    }
  };

}

function stopSequenceVoices(owner) {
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
