// Runs the voice check on labelled WAV files, the way the browser feeds it.
// Usage: node tests/run-check.mjs <labels.tsv> <wav dir> [--rate 48000] [--snr 10] [--json out.json]
// labels.tsv: file<TAB>MALE|FEMALE per line
import fs from 'node:fs';
import path from 'node:path';
import { VoiceGenderCheck, DEFAULTS } from '../voice-check.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const [labels, dir] = args;
const rate = +opt('--rate', 0), snr = opt('--snr', null), out = opt('--json', null);
const over = JSON.parse(opt('--opts', '{}'));

function readWav(file) {
  const b = fs.readFileSync(file);
  let p = 12, fmt = null, data = null;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4), sz = b.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { tag: b.readUInt16LE(p + 8), ch: b.readUInt16LE(p + 10), rate: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    if (id === 'data') data = b.subarray(p + 8, p + 8 + sz);
    p += 8 + sz + (sz & 1);
  }
  const n = data.length / (fmt.bits / 8) / fmt.ch, x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * fmt.ch * fmt.bits / 8;
    x[i] = fmt.tag === 3 ? data.readFloatLE(o) : data.readInt16LE(o) / 32768;
  }
  return { x, rate: fmt.rate };
}
function resample(x, from, to) {
  const n = Math.floor(x.length * to / from), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i * from / to, k = Math.floor(t), f = t - k; y[i] = x[k] * (1 - f) + (x[Math.min(k + 1, x.length - 1)] || 0) * f; }
  return y;
}
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function gauss() { return Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()); }
function addNoise(x, db) {
  let p = 0, c = 0; for (const v of x) if (Math.abs(v) > 0.01) { p += v * v; c++; }
  const s = Math.sqrt((p / Math.max(c, 1)) / 10 ** (db / 10));
  return x.map(v => v + s * gauss());
}

const rows = fs.readFileSync(labels, 'utf8').trim().split('\n').map(l => l.split('\t'));
const res = [];
for (const [f, g] of rows) {
  let { x, rate: r } = readWav(path.join(dir, f));
  if (rate && rate !== r) { x = resample(x, r, rate); r = rate; }
  if (snr !== null) x = addNoise(x, +snr);
  const ck = new VoiceGenderCheck(r, over);
  let result = null, fed = 0;
  for (let i = 0; i < x.length && !result; i += 128) { result = ck.push(x.subarray(i, i + 128)); fed += 128; }
  const final = result || ck.estimate() || { gender: 'unsure', confidence: 0, medianHz: 0, voicedSec: 0 };
  res.push({ f, truth: g.toLowerCase(), ...final, audioSec: +(fed / r).toFixed(1), decided: !!result });
}
const tally = (t) => {
  const s = res.filter(r => r.truth === t), n = s.length;
  const right = s.filter(r => r.gender === t).length, wrong = s.filter(r => r.gender !== t && r.gender !== 'unsure').length, uns = n - right - wrong;
  return { n, right, wrong, unsure: uns };
};
const secs = res.map(r => r.audioSec).sort((a, b) => a - b);
const summary = { male: tally('male'), female: tally('female'), medianSecondsToDecide: secs[secs.length >> 1], p90SecondsToDecide: secs[Math.floor(secs.length * 0.9)] };
console.log(JSON.stringify(summary));
if (out) fs.writeFileSync(out, JSON.stringify({ summary, settings: { ...DEFAULTS, ...over, rate: rate || 'native', snr }, results: res }, null, 1));
