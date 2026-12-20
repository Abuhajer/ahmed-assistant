// Simulates a call: the caller's clip is sent as 25 ms base64 PCM16 chunks, the
// way the ElevenLabs web client reports them. While the "assistant" talks, a
// clip of a man's voice leaks into the mic, to check that it is ignored.
// Usage: node tests/simulate-call.mjs <labels.tsv> <wav dir> <assistant-voice.wav> [--json out]
import fs from 'node:fs';
import path from 'node:path';
import { CallVoiceCheck } from '../voice-check.js';

const [labels, dir, agentWav] = process.argv.slice(2);
const out = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null;
function readWav(file) {
  const b = fs.readFileSync(file); let p = 12, fmt, data;
  while (p + 8 <= b.length) { const id = b.toString('ascii', p, p + 4), sz = b.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { tag: b.readUInt16LE(p + 8), bits: b.readUInt16LE(p + 22) };
    if (id === 'data') data = b.subarray(p + 8, p + 8 + sz); p += 8 + sz + (sz & 1); }
  const n = data.length / (fmt.bits / 8), x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = fmt.tag === 3 ? data.readFloatLE(i * 4) : data.readInt16LE(i * 2) / 32768;
  return x; // these files are 16 kHz mono
}
const toB64 = (x) => { const b = Buffer.alloc(x.length * 2); x.forEach((v, i) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), i * 2)); return b.toString('base64'); };
const agent = readWav(agentWav).subarray(0, 16000 * 3);           // 3 s of a man's voice
const rows = fs.readFileSync(labels, 'utf8').trim().split('\n').map(l => l.split('\t'));
const res = [];
for (const [f, g] of rows) {
  const caller = readWav(path.join(dir, f));
  let speaking = true, notes = [], t = 0;
  const vc = new CallVoiceCheck({ isAgentSpeaking: () => speaking, send: (text, r) => notes.push({ ...r, atSec: +(t / 16000).toFixed(1) }) });
  // assistant greets (leaks into mic at 30% level), then the caller talks twice (clip repeated as a second turn)
  const stream = [[agent.map(v => v * 0.3), true], [caller, false], [agent.subarray(0, 16000).map(v => v * 0.3), true], [caller, false]];
  for (const [x, sp] of stream) { speaking = sp;
    for (let i = 0; i < x.length; i += 400) { vc.onOutgoingEvent({ user_audio_chunk: toB64(x.subarray(i, i + 400)) }); t += Math.min(400, x.length - i); } }
  const last = notes[notes.length - 1] || { gender: 'none' };
  res.push({ f, truth: g.toLowerCase(), first: notes[0] && notes[0].gender, final: last.gender, notes });
}
const t = (k) => { const s = res.filter(r => r.truth === k);
  return { n: s.length, firstRight: s.filter(r => r.first === k).length, firstUnsure: s.filter(r => r.first === 'unsure').length,
    finalRight: s.filter(r => r.final === k).length, finalWrong: s.filter(r => r.final !== k && !['unsure', 'none'].includes(r.final)).length,
    finalUnsure: s.filter(r => ['unsure', 'none'].includes(r.final)).length, twoNotes: s.filter(r => r.notes.length > 1).length }; };
const summary = { male: t('male'), female: t('female') };
console.log(JSON.stringify(summary));
if (out) fs.writeFileSync(out, JSON.stringify({ summary, results: res }, null, 1));
