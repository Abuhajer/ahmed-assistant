/*
 * Caller voice check: guesses from the caller's own voice whether to talk to them
 * as a man or a woman in Arabic (إنتَ / إنتِ), so the assistant uses the right
 * verb and adjective forms.
 *
 * How it works: it measures the pitch (F0) of the caller's voiced speech with
 * the YIN method, takes the median over about 1.5 to 4 seconds of speech, and
 * turns it into a probability. Adult men usually speak around 85-155 Hz and
 * adult women around 165-255 Hz. Voices in between come back as "unsure", and
 * the assistant then uses gender-neutral wording and asks the caller's name.
 *
 * Everything runs in the browser on the call's own mic audio. Nothing extra
 * leaves the device: only a one-line note is passed to the agent.
 *
 * Limits: a child's voice sounds "female" to a pitch check, and some adult
 * voices sit in the middle band. The prompt tells the agent that what the
 * caller says about themselves (their name, "أنا تعبانة") always wins.
 */

/* Tuned on half of 963 Arabic clips (Google FLEURS, ar_eg) and tested on the rest. See tests/README.md. */
export const DEFAULTS = {
  targetRate: 16000,     // analysis sample rate
  frameMs: 40,           // analysis window
  hopMs: 20,             // step between windows
  fMin: 65,              // lowest pitch searched (Hz)
  fMax: 400,             // highest pitch searched (Hz)
  yinThreshold: 0.15,    // YIN dip threshold
  maxAperiodicity: 0.3,  // drop frames that are not clearly voiced
  pivotHz: 168,          // pitch where man/woman is 50/50
  widthLn: 0.075,        // softness of the boundary (in ln Hz)
  sureAt: 0.8,           // probability needed to call it
  minVoicedSec: 2.0,     // decide no sooner than this much voiced speech
  maxVoicedSec: 5.0,     // decide no later than this (may be "unsure")
};

export class VoiceGenderCheck {
  constructor(inputRate, opts = {}) {
    this.o = { ...DEFAULTS, ...opts };
    this.inRate = inputRate;
    this.step = inputRate / this.o.targetRate;   // resampling step
    this.pos = 0;                                 // fractional read position
    this.lp = 0;                                  // low-pass state
    this.prev = 0;
    this.buf = new Float32Array(Math.round(this.o.targetRate * 2));
    this.len = 0;
    this.frame = Math.round(this.o.targetRate * this.o.frameMs / 1000);
    this.hop = Math.round(this.o.targetRate * this.o.hopMs / 1000);
    this.tauMin = Math.floor(this.o.targetRate / this.o.fMax);
    this.tauMax = Math.ceil(this.o.targetRate / this.o.fMin);
    this.d = new Float32Array(this.tauMax + 1);
    this.f0 = [];             // pitch of each voiced frame
    this.noise = 1e-3;        // running noise floor (RMS)
    this.frames = 0;
    this.result = null;
    // one-pole low-pass at about 3.5 kHz before resampling
    this.alpha = 1 - Math.exp(-2 * Math.PI * 3500 / inputRate);
  }

  /** Feed raw mono samples at the input rate. Returns the result once decided. */
  push(samples) {
    if (this.result) return this.result;
    for (let i = 0; i < samples.length; i++) {
      this.lp += this.alpha * (samples[i] - this.lp);
      const cur = this.lp;
      // linear resampling to targetRate
      while (this.pos <= 1) {
        const v = this.prev + (cur - this.prev) * this.pos;
        this.buf[this.len++] = v;
        this.pos += this.step;
        if (this.len >= this.frame) { this._analyse(); if (this.result) return this.result; }
      }
      this.pos -= 1;
      this.prev = cur;
    }
    return this.result;
  }

  _analyse() {
    const N = this.frame, x = this.buf;
    // energy gate with an adaptive noise floor
    let e = 0, mean = 0;
    for (let i = 0; i < N; i++) mean += x[i];
    mean /= N;
    for (let i = 0; i < N; i++) { const v = x[i] - mean; e += v * v; }
    const rms = Math.sqrt(e / N);
    this.frames++;
    if (rms < this.noise * 1.5) this.noise = 0.95 * this.noise + 0.05 * rms;
    else this.noise = Math.min(this.noise * 1.002, rms);
    if (rms > Math.max(0.0004, this.noise * 3)) {
      const f = this._yin(x, N);
      if (f) this.f0.push(f);
    }
    // slide by one hop
    x.copyWithin(0, this.hop, this.len);
    this.len -= this.hop;
    this._maybeDecide();
  }

  _yin(x, N) {
    const { tauMin, tauMax, d } = this, W = N - tauMax;
    if (W < 64) return 0;
    d[0] = 1;
    let run = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
      let s = 0;
      for (let j = 0; j < W; j++) { const v = x[j] - x[j + tau]; s += v * v; }
      run += s;
      d[tau] = run > 0 ? s * tau / run : 1;
    }
    let best = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (d[tau] < this.o.yinThreshold) {
        while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++;
        best = tau; break;
      }
    }
    if (best < 0) return 0;
    if (d[best] > this.o.maxAperiodicity) return 0;
    // parabolic interpolation
    let t = best;
    if (best > 1 && best < tauMax) {
      const a = d[best - 1], b = d[best], c = d[best + 1], den = a + c - 2 * b;
      if (den > 0) t = best + (a - c) / (2 * den);
    }
    const f = this.o.targetRate / t;
    return f >= this.o.fMin && f <= this.o.fMax ? f : 0;
  }

  /** Current estimate, even before a final decision. */
  estimate() {
    const n = this.f0.length;
    if (n < 5) return null;
    const s = Float64Array.from(this.f0).sort();
    const med = s[n >> 1];
    const pFemale = 1 / (1 + Math.exp(-(Math.log(med) - Math.log(this.o.pivotHz)) / this.o.widthLn));
    const voicedSec = n * this.o.hopMs / 1000;
    const p = Math.max(pFemale, 1 - pFemale);
    const gender = p >= this.o.sureAt ? (pFemale > 0.5 ? 'female' : 'male') : 'unsure';
    return { gender, confidence: +p.toFixed(2), pFemale: +pFemale.toFixed(3), medianHz: Math.round(med), voicedSec: +voicedSec.toFixed(1) };
  }

  _maybeDecide() {
    const voicedSec = this.f0.length * this.o.hopMs / 1000;
    if (voicedSec < this.o.minVoicedSec) return;
    const est = this.estimate();
    if (!est) return;
    if (est.gender !== 'unsure' || voicedSec >= this.o.maxVoicedSec) this.result = est;
  }
}

/** The note the agent reads. Plain text, no audio. */
export function noteFor(r) {
  if (r.gender === 'female') return `Voice check: the caller sounds like a woman (confidence ${r.confidence}). In Arabic, address her with feminine forms (إنتِ، كيفِك، بِدِّك، تعالي، حبيبتي) unless she tells you otherwise. What the caller says about herself always wins over this guess.`;
  if (r.gender === 'male') return `Voice check: the caller sounds like a man (confidence ${r.confidence}). In Arabic, address him with masculine forms (إنتَ، كيفَك، بِدَّك، تعال، حبيبي) unless he tells you otherwise. What the caller says about himself always wins over this guess.`;
  return `Voice check: unsure whether the caller is a man or a woman. Keep using gender-neutral wording (see "Caller gender" in your instructions). If you don't know their name yet, ask for it politely once, for example "تشرّفنا، مين معي؟".`;
}

/**
 * Call helper. Feed it the call's own outgoing mic chunks (the ElevenLabs web
 * client reports them through onOutgoingEvent as base64 16-bit PCM at 16 kHz),
 * so no second microphone is opened. It skips audio while the assistant is
 * speaking, sends one note to the agent, and if that note was "unsure" it keeps
 * listening (up to laterMaxVoicedSec of speech) and sends a second note once sure.
 */
export class CallVoiceCheck {
  constructor({ rate = 16000, isAgentSpeaking = () => false, send, laterMaxVoicedSec = 20, opts } = {}) {
    this.check = new VoiceGenderCheck(rate, opts);
    this.isAgentSpeaking = isAgentSpeaking;
    this.send = send;
    this.laterMax = laterMaxVoicedSec;
    this.sent = [];
    this.done = false;
  }
  /** Pass every onOutgoingEvent event here. */
  onOutgoingEvent(ev) {
    if (this.done || !ev || typeof ev.user_audio_chunk !== 'string') return;
    if (this.isAgentSpeaking()) return;   // never analyse the assistant's own voice
    this.pushPcm16(base64ToFloat(ev.user_audio_chunk));
  }
  pushPcm16(x) {
    if (this.done) return;
    const r = this.check.push(x);
    if (!r) {
      if (this.sent.length && this.check.f0.length * this.check.o.hopMs / 1000 >= this.laterMax) this.done = true;
      return;
    }
    this.sent.push(r);
    try { this.send(noteFor(r), r); } catch (e) {}
    if (r.gender === 'unsure' && this.sent.length === 1) {
      this.check.result = null;                // keep listening for a clearer answer
      this.check.o.maxVoicedSec = Infinity;
    } else this.done = true;
  }
}

export function base64ToFloat(b64) {
  const bin = atob(b64), n = bin.length >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 32768;
  }
  return out;
}
