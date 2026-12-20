# Voice check tests

`voice-check.js` guesses from the caller's pitch whether to address them as a
man or a woman in Arabic. These scripts measure it on labelled Arabic speech.

## Data

Google FLEURS, Egyptian Arabic (`ar_eg`), CC BY 4.0, from the public archive at
`storage.googleapis.com/xtreme_translations/FLEURS102/ar_eg.tar.gz`.
Used: all 418 male clips and 250 random female clips of the train split
(split 50/50 into a tuning half and a held-out test half, seed 3), plus all
295 dev clips (all female). The audio isn't committed.

FLEURS has only a handful of speakers per language and no speaker IDs, so the
numbers below say more about these voices than about every caller. One higher
pitched male reader causes most of the "unsure" and wrong male results.

## Commands

    node tests/run-check.mjs <labels.tsv> <wav dir> [--rate 48000] [--snr 10] [--json out.json]
    node tests/simulate-call.mjs <labels.tsv> <wav dir> <assistant.wav> [--json out.json]

`labels.tsv` lines are `file<TAB>MALE|FEMALE`. The splits used are in `tests/data/`.

## Results (held-out half: 210 men, 124 women; dev: 295 women)

| Run | Men right / wrong / unsure | Women right / wrong / unsure |
|---|---|---|
| 16 kHz (as the call sends it) | 164 / 3 / 43 | 117 / 2 / 5 |
| 48 kHz input | 164 / 3 / 43 | 117 / 2 / 5 |
| 48 kHz, noise at 15 dB SNR | 160 / 4 / 46 | 116 / 1 / 7 |
| 48 kHz, noise at 5 dB SNR (very noisy) | 124 / 7 / 79 | 102 / 1 / 21 |
| Dev set, other women's recordings | | 241 / 0 / 54 |
| Call simulation, final note* | 159 / 4 / 47 | 117 / 2 / 5 |

\* `simulate-call.mjs`: a 3 s greeting in a man's voice leaks into the mic at 30% while the
assistant "speaks" and must be ignored, then the caller's clip is sent twice as
25 ms base64 chunks, the way the ElevenLabs client reports them. The women's
results matched the clean run, so the assistant's own voice did not leak into the check.

"Unsure" is the safe outcome: the assistant keeps gender-neutral wording and
asks the caller's name. The first note usually arrives after about 5 s of the
caller's audio (median 5.5 s, 90% within 9 s).

Saved runs are in `tests/results/`.
