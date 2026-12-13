'use strict';

const linkRole = get('clock-link-role');
const clockOut = get('clock-link-out');
const cvOut = get('clock-link-cv');
const clockIn = get('clock-link-in');
const linkStatus = get('clock-link-status');
const linkChannel = typeof BroadcastChannel === 'function'
  ? new BroadcastChannel('west-coast-legend.clock.v1') : null;
const linkSender = globalThis.crypto?.randomUUID?.() ?? String(Math.random());
let linkCV = [];
let linkMaster;
let linkMasterSeen = 0;
let nextPulserTick;
let pulserLinkTimer;

const linkNow = () => performance.timeOrigin + performance.now();
const linkTime = time => linkNow() + (time - audio.currentTime) * 1000;

function externalClockFor(bank) {
  return Boolean(linkChannel && linkRole.value === 'slave' && clockIn.value === bank);
}

function clockLinkVoltage(time) {
  if (linkRole.value !== 'slave') return 0;
  const at = audio ? linkTime(time) : linkNow();
  for (let i = linkCV.length - 1; i >= 0; i--) {
    if (linkCV[i].at <= at + 2) return linkCV[i].voltage;
  }
  return 0;
}

function sendClockLink(source, time, voltage, pulser = false) {
  if (!linkChannel || linkRole.value !== 'master') return;
  const pulse = clockOut.value === source || (pulser && clockOut.value === 'pulser');
  const cv = cvOut.value === source ? voltage : undefined;
  if (!pulse && cv === undefined) return;
  linkChannel.postMessage({sender: linkSender, at: linkTime(time), pulse, cv});
}

function updateClockLink() {
  if (pulserLinkTimer !== undefined) clearInterval(pulserLinkTimer);
  pulserLinkTimer = undefined;
  nextPulserTick = undefined;
  linkCV = [];
  linkMaster = undefined;
  linkMasterSeen = 0;
  if (!linkChannel) {
    linkStatus.textContent = 'Window sync is unavailable in this browser.';
    return;
  }
  const master = linkRole.value === 'master';
  const slave = linkRole.value === 'slave';
  linkStatus.textContent = master ? 'Master · only patched outputs are sent.' :
    slave ? 'Slave · press Run to arm the patched sequencer.' : 'Window sync is off.';
  if (master && clockOut.value === 'pulser') {
    pulserLinkTimer = setInterval(() => {
      if (document.hidden || get('pulser').value !== 'loop' ||
          (running && !chained && get('clock').value === 'pulser')) {
        nextPulserTick = undefined;
        return;
      }
      const now = linkNow();
      if (nextPulserTick === undefined || nextPulserTick < now) nextPulserTick = now + 45;
      while (nextPulserTick <= now + 85) {
        linkChannel.postMessage({sender: linkSender, at: nextPulserTick, pulse: true});
        nextPulserTick += value('period');
      }
    }, 8);
  }
}

if (linkChannel) linkChannel.onmessage = ({data}) => {
  if (linkRole.value !== 'slave' || document.hidden || !data ||
      typeof data.sender !== 'string' || !Number.isFinite(data.at)) return;
  const now = linkNow();
  if (data.at < now - 75 || data.at > now + 1000) return;
  const validCV = Number.isFinite(data.cv) && data.cv >= 0 && data.cv <= 10;
  if (!validCV && data.pulse !== true) return;
  if (linkMaster && data.sender !== linkMaster && now - linkMasterSeen < 12000) return;
  if (linkMaster !== data.sender) linkCV = [];
  linkMaster = data.sender;
  linkMasterSeen = now;
  if (validCV) {
    linkCV.push({at: data.at, voltage: data.cv});
    linkCV.sort((left, right) => left.at - right.at);
    if (linkCV.length > 32) linkCV.shift();
  }
  if (data.pulse !== true || !canSchedule() || clockIn.value === 'none') return;
  const target = clockIn.value;
  const sender = linkMaster;
  setTimeout(() => {
    if (linkMaster !== sender || !externalClockFor(target) || !canSchedule()) return;
    const remaining = (data.at - linkNow()) / 1000;
    if (remaining < -0.075) return;
    receiveClockLink(target, Math.max(audio.currentTime + 0.003, audio.currentTime + remaining));
  }, 5);
};

for (const control of [linkRole, clockOut, cvOut, clockIn]) {
  control.addEventListener('change', updateClockLink);
}
updateClockLink();
