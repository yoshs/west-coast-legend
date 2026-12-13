'use strict';

function buildLoopPlan(loopCount) {
  const countA = value('stages');
  const countB = value('stagesB');
  const bank = get('export-sequence').value;
  const clock = get('clock').value;
  const useAClock = !chained && (synced || bank !== 'B');
  if (useAClock && (clock === 'keys' || (clock === 'pulser' && get('pulser').value === 'once'))) {
    throw new Error('Choose Tempo or a repeating Pulser to export this sequence.');
  }

  const notes = [];
  const randomState = createRandomVoltageState();
  const voltages = {};
  const envelopes = [];
  const trackEnvelope = ['zeroA', 'zeroB'].some(input => connected('env', input) || connected('invEnv', input));
  let time = 0;
  function appendStage(source, index) {
    const sample = sampleEnvelope(envelopes, time);
    const {enabled, event} = stageEvent(source, index, randomState, voltages, time, sample);
    if (enabled) {
      notes.push({time, event});
      if (trackEnvelope) rememberEnvelope(envelopes, noteEnvelope(time, event.offset, audio?.sampleRate ?? 44100));
    }
    return event;
  }

  if (!synced && !chained && bank === 'both') {
    const banks = [
      {source: 'A', stages: countA, remaining: countA * loopCount, time: 0},
      {source: 'B', stages: countB, remaining: countB * loopCount, time: 0}
    ];
    while (banks.some(sequence => sequence.remaining > 0)) {
      const [left, right] = banks;
      const sequence = !right.remaining || (left.remaining && left.time <= right.time) ? left : right;
      time = sequence.time;
      const index = (sequence.stages * loopCount - sequence.remaining) % sequence.stages;
      const {period} = appendStage(sequence.source, index);
      sequence.time += sequence.source === 'A' && clock === 'pulser' ? period : tempoInterval(sequence.source);
      sequence.remaining--;
    }
    const duration = Math.max(...banks.map(sequence => sequence.time));
    if (duration > 120) throw new Error('Choose fewer loops. Exports are limited to 120 seconds.');
    return {notes, duration};
  }

  for (let loop = 0; loop < loopCount; loop++) {
    if (chained) {
      for (let i = 0; i < countA; i++) {
        appendStage('A', i);
        time += tempoInterval('A');
      }
      for (let i = 0; i < countB; i++) {
        appendStage('B', i);
        time += tempoInterval('B');
      }
    } else if (synced) {
      let count = countA;
      while (count % countB) count += countA;
      for (let i = 0; i < count; i++) {
        if (!sendsGate('B')) voltages.B = stageVoltage('B', i % countB);
        const {period} = appendStage('A', i % countA);
        appendStage('B', i % countB);
        time += clock === 'pulser' ? period : tempoInterval('A');
      }
    } else {
      const count = bank === 'B' ? countB : countA;
      for (let i = 0; i < count; i++) {
        const {period} = appendStage(bank, i);
        time += useAClock && clock === 'pulser' ? period : tempoInterval(bank);
      }
    }
    if (time > 120 || notes.length > 1500) throw new Error('Choose fewer loops. Exports are limited to 120 seconds and 1,500 notes.');
  }
  return {notes, duration: time};
}

function encodeLoopWav(buffer, frameCount) {
  const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
  let peak = 0;
  // Wrap decays and echoes into the beginning so the WAV stays an exact loop length.
  for (const samples of channels) {
    for (let frame = frameCount; frame < samples.length; frame++) {
      samples[frame % frameCount] += samples[frame];
    }
    for (let frame = 0; frame < frameCount; frame++) peak = Math.max(peak, Math.abs(samples[frame]));
  }
  return encodeWav(channels, frameCount, buffer.sampleRate, peak > 0.98 ? 0.98 / peak : 1);
}

function encodeWav(channels, frameCount, sampleRate, gain = 1) {
  const pcm = sample => Math.round(Math.max(-1, Math.min(1, sample * gain)) * 32767);
  const bytes = new ArrayBuffer(44 + frameCount * 4);
  const view = new DataView(bytes);
  const tag = (offset, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  tag(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, frameCount * 4, true);
  for (let i = 0; i < frameCount; i++) {
    view.setInt16(44 + i * 4, pcm(channels[0][i]), true);
    view.setInt16(46 + i * 4, pcm(channels[1][i]), true);
  }
  return new Blob([bytes], {type: 'audio/wav'});
}

let exportUrl;
let activeRecording;

function showDownload(blob, extension, prefix) {
  if (exportUrl) URL.revokeObjectURL(exportUrl);
  exportUrl = URL.createObjectURL(blob);
  const download = document.createElement('a');
  download.href = exportUrl;
  download.download = 'west-coast-legend-' + prefix + '.' + extension;
  download.textContent = extension === 'wav' ? 'Download WAV' : 'Download AAC (.m4a)';
  get('export-status').append(download);
}

function aacMimeType() {
  if (typeof MediaRecorder !== 'undefined') {
    for (const type of ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4']) {
      if (MediaRecorder.isTypeSupported(type)) return type;
    }
  }
  throw new Error('This browser cannot record AAC. Select WAV instead.');
}

function startAacRecording(context, source, mimeType, timeslice) {
  const destination = context.createMediaStreamDestination();
  const recorder = new MediaRecorder(destination.stream, {mimeType, audioBitsPerSecond: 192000});
  const chunks = [];
  const started = new Promise(resolve => { recorder.onstart = resolve; });
  let markFirstChunk;
  const firstChunk = new Promise(resolve => { markFirstChunk = resolve; });
  let rejectResult;
  const result = new Promise((resolve, reject) => {
    rejectResult = reject;
    recorder.ondataavailable = event => {
      if (event.data.size) {
        chunks.push(event.data);
        markFirstChunk();
      }
    };
    recorder.onerror = event => reject(event.error || new Error('AAC recording failed.'));
    recorder.onstop = () => {
      const blob = new Blob(chunks, {type: 'audio/mp4'});
      if (blob.size) resolve(blob);
      else reject(new Error('The recording contains no audio.'));
    };
  });
  const cleanup = () => {
    source.disconnect(destination);
    for (const track of destination.stream.getTracks()) track.stop();
  };
  source.connect(destination);
  try {
    recorder.start(timeslice);
  } catch (error) {
    rejectResult(error);
  }
  const finished = result.finally(() => {
    if (recorder.state !== 'inactive') recorder.stop();
    cleanup();
  });
  return {
    ready: Promise.race([
      started,
      finished.then(() => { throw new Error('AAC recording stopped before it started.'); })
    ]),
    firstChunk,
    isRecording: () => recorder.state === 'recording',
    result: finished,
    stop() {
      if (recorder.state !== 'inactive') recorder.stop();
    }
  };
}

function startWavRecording(context, source) {
  const processor = context.createScriptProcessor(2048, 2, 2);
  const chunks = [];
  let frameCount = 0;
  let resolveResult;
  const result = new Promise(resolve => { resolveResult = resolve; });
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    processor.onaudioprocess = null;
    source.disconnect(processor);
    processor.disconnect();
    const channels = [new Float32Array(frameCount), new Float32Array(frameCount)];
    let offset = 0;
    for (const [left, right] of chunks) {
      channels[0].set(left, offset);
      channels[1].set(right, offset);
      offset += left.length;
    }
    resolveResult(frameCount ? encodeWav(channels, frameCount, context.sampleRate) : null);
  }
  processor.onaudioprocess = ({inputBuffer}) => {
    chunks.push([inputBuffer.getChannelData(0).slice(), inputBuffer.getChannelData(1).slice()]);
    frameCount += inputBuffer.length;
    if (frameCount >= context.sampleRate * 180) stop();
  };
  source.connect(processor);
  // A silent output keeps the recording tap active without doubling the live signal.
  processor.connect(context.destination);
  return {result, stop};
}

function createLoopMix(context) {
  const graph = createAudioGraph(context, null);
  const voices = new Set();
  graph.trackSource = voice => {
    voices.add(voice);
    voice.onended = () => voices.delete(voice);
  };
  return {
    graph,
    start(plan, time) {
      const key = value('base');
      for (const note of plan.notes) sound(time + note.time, note.event, key, 'export', graph);
    },
    stop() {
      for (const voice of voices) voice.stop();
      graph.output.disconnect();
    }
  };
}

async function recordLoopAac(plan, mimeType) {
  const context = audio;
  const mix = createLoopMix(context);
  const {graph} = mix;
  const recording = startAacRecording(context, graph.output, mimeType, 100);
  const primer = context.createConstantSource();
  primer.offset.value = 0.00001;
  primer.connect(graph.output);
  let interrupted = false;
  let warmupTimer;

  function abort() {
    interrupted = true;
    recording.stop();
  }
  function checkVisibility() {
    if (document.hidden) abort();
  }
  function checkAudioState() {
    if (context.state !== 'running') abort();
  }

  document.addEventListener('visibilitychange', checkVisibility);
  context.addEventListener('statechange', checkAudioState);
  primer.onended = recording.stop;
  primer.start();
  try {
    checkVisibility();
    await recording.ready;
    // Some MP4 implementations emit only a final chunk, so bound the warmup.
    await Promise.race([
      recording.firstChunk,
      recording.result,
      new Promise(resolve => { warmupTimer = setTimeout(resolve, 250); })
    ]);
    if (interrupted) throw new Error('Keep this tab visible until AAC export finishes.');
    if (!recording.isRecording()) throw new Error('AAC recording stopped before the first step.');
    const start = context.currentTime + 0.025;
    get('export-status').textContent = 'Recording AAC from the first step…';
    mix.start(plan, start);
    primer.stop(start + plan.duration + 0.05);
    const blob = await recording.result;
    if (interrupted) throw new Error('Keep this tab visible until AAC export finishes.');
    return blob;
  } finally {
    clearTimeout(warmupTimer);
    recording.stop();
    primer.stop();
    primer.disconnect();
    mix.stop();
    document.removeEventListener('visibilitychange', checkVisibility);
    context.removeEventListener('statechange', checkAudioState);
  }
}

const wavCaptureContexts = new WeakMap();
const wavCaptureSource = `
  class LoopCapture extends AudioWorkletProcessor {
    constructor({processorOptions: {frames}}) {
      super();
      this.channels = [new Float32Array(frames), new Float32Array(frames)];
      this.frames = frames;
      this.startFrame = null;
      this.ready = false;
      this.port.onmessage = ({data}) => { this.startFrame = data.startFrame; };
    }

    process([input], [output]) {
      if (!this.ready) {
        this.ready = true;
        this.port.postMessage({ready: true});
      }
      const start = this.startFrame;
      if (start === null) return true;
      if (this.written === undefined && currentFrame > start) {
        this.port.postMessage({error: 'WAV recording started too late.'});
        return false;
      }
      const count = output[0].length;
      const lo = Math.max(0, start - currentFrame);
      const hi = Math.min(count, start + this.frames - currentFrame);
      if (hi <= lo) return true;
      const offset = currentFrame + lo - start;
      for (let channel = 0; channel < 2; channel++) {
        const samples = input[channel] ?? input[0];
        if (samples) this.channels[channel].set(samples.subarray(lo, hi), offset);
      }
      this.written = offset + hi - lo;
      if (this.written < this.frames) return true;
      this.port.postMessage({channels: this.channels}, this.channels.map(channel => channel.buffer));
      return false;
    }
  }
  registerProcessor('west-coast-loop-capture', LoopCapture);
`;

function loadWavCapture(context) {
  if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') return Promise.resolve(false);
  if (!wavCaptureContexts.has(context)) {
    const sourceUrl = URL.createObjectURL(new Blob([wavCaptureSource], {type: 'text/javascript'}));
    const loaded = context.audioWorklet.addModule(sourceUrl)
      .then(() => true, () => false)
      .finally(() => URL.revokeObjectURL(sourceUrl));
    wavCaptureContexts.set(context, loaded);
  }
  return wavCaptureContexts.get(context);
}

async function recordLoopWav(plan) {
  const context = audio;
  if (!await loadWavCapture(context)) return renderLoopWav(plan);

  const {sampleRate} = context;
  const frames = Math.round(plan.duration * sampleRate);
  const mix = createLoopMix(context);
  const capture = new AudioWorkletNode(context, 'west-coast-loop-capture', {
    channelCount: 2,
    channelCountMode: 'explicit',
    outputChannelCount: [1],
    processorOptions: {frames}
  });

  let abort;
  let deadline;
  const recording = new Promise((resolve, reject) => {
    abort = () => reject(new Error('Keep this tab visible until WAV export finishes.'));
    deadline = setTimeout(() => reject(new Error('WAV recording did not receive audio.')),
      (plan.duration + 5) * 1000);

    capture.onprocessorerror = () => reject(new Error('WAV recording stopped unexpectedly.'));
    capture.port.onmessage = ({data}) => {
      if (data.error) {
        reject(new Error(data.error));
      } else if (data.channels) {
        resolve(data.channels);
      } else if (data.ready) {
        try {
          // The recorder and first note use the same audio sample as their origin.
          const startFrame = Math.ceil((context.currentTime + 0.15) * sampleRate);
          capture.port.postMessage({startFrame});
          get('export-status').textContent = 'Recording WAV from the first step…';
          mix.start(plan, startFrame / sampleRate);
        } catch (error) {
          reject(error);
        }
      }
    };
  });
  const checkVisibility = () => { if (document.hidden) abort(); };
  const checkAudioState = () => { if (context.state !== 'running') abort(); };
  document.addEventListener('visibilitychange', checkVisibility);
  context.addEventListener('statechange', checkAudioState);
  try {
    // The capture node outputs silence. This connection keeps it processing.
    mix.graph.output.connect(capture).connect(context.destination);
    checkVisibility();
    checkAudioState();
    const channels = await recording;
    return encodeWav(channels, frames, sampleRate);
  } finally {
    clearTimeout(deadline);
    document.removeEventListener('visibilitychange', checkVisibility);
    context.removeEventListener('statechange', checkAudioState);
    capture.port.close();
    capture.disconnect();
    mix.stop();
  }
}

async function renderLoopWav({notes, duration}) {
  const sampleRate = 44100;
  const frames = Math.round(duration * sampleRate);
  const tailSeconds = value('delayMix') > 0 ? 16 : value('reverb') > 0 ? 12 : 8;
  const offline = new OfflineAudioContext(2, frames + tailSeconds * sampleRate, sampleRate);
  const graph = createAudioGraph(offline);
  const key = value('base');
  for (const note of notes) sound(note.time, note.event, key, 'export', graph);
  const buffer = await offline.startRendering();
  return encodeLoopWav(buffer, frames);
}

get('export-wav').onclick = async () => {
  const button = get('export-wav');
  const recordButton = get('record-audio');
  const status = get('export-status');
  const loopCount = Number(get('export-loops').value);
  if (!Number.isInteger(loopCount) || loopCount < 1 || loopCount > 8) {
    status.textContent = 'Enter a loop count between 1 and 8.';
    return;
  }
  const format = get('export-format').value;
  button.disabled = recordButton.disabled = true;
  status.textContent = 'Rendering loops…';
  try {
    const mimeType = format === 'aac' ? aacMimeType() : null;
    await enableAudio();
    const plan = buildLoopPlan(loopCount);
    status.textContent = 'Preparing ' + (mimeType ? 'AAC' : 'WAV') + ' recording…';
    const blob = await (mimeType ? recordLoopAac(plan, mimeType) : recordLoopWav(plan));
    status.textContent = 'Ready · ' + plan.duration.toFixed(3) + ' s of sequence · ';
    showDownload(blob, mimeType ? 'm4a' : 'wav', 'loops');
  } catch (error) {
    status.textContent = 'Unable to export. ' + error.message;
  } finally {
    button.disabled = recordButton.disabled = false;
  }
};

get('record-audio').onclick = async () => {
  const button = get('record-audio');
  const exportButton = get('export-wav');
  const status = get('export-status');
  if (activeRecording) {
    button.disabled = true;
    activeRecording.stop();
    return;
  }

  const format = get('export-format').value;
  button.disabled = exportButton.disabled = true;
  let autoStop;
  try {
    const mimeType = format === 'aac' ? aacMimeType() : null;
    await enableAudio();
    activeRecording = mimeType ? startAacRecording(audio, liveGraph.output, mimeType)
      : startWavRecording(audio, liveGraph.output);
    if (mimeType) {
      status.textContent = 'Preparing AAC recording…';
      await activeRecording.ready;
    }
    autoStop = setTimeout(activeRecording.stop, 180000);
    button.disabled = false;
    button.textContent = 'Stop Recording';
    button.setAttribute('aria-pressed', 'true');
    status.textContent = 'Recording the main output · up to 3 minutes';
    const blob = await activeRecording.result;
    if (!blob) throw new Error('The recording contains no audio.');
    status.textContent = 'Ready · ';
    showDownload(blob, mimeType ? 'm4a' : 'wav', 'performance');
  } catch (error) {
    status.textContent = 'Unable to record. ' + error.message;
  } finally {
    clearTimeout(autoStop);
    activeRecording = undefined;
    button.textContent = 'Record Performance';
    button.setAttribute('aria-pressed', 'false');
    button.disabled = exportButton.disabled = false;
  }
};
