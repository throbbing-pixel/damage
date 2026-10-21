# Checklist evaluators: agent setup and pitch-analysis integration

## Status and entry point

This is an agent-facing integration design and setup guide. DAMAGE currently supports project checklists, frozen per-generation criteria, manual review results, and preview/apply of missing criteria. It does **not yet** have an evaluator registry, a script runner, automatic checks, or an `analyze-pitch` endpoint. Do not tell a user an evaluator has been installed or scheduled until those capabilities have been implemented and verified.

Read [AGENT_API.md](AGENT_API.md#generation-review-checklists) for the working review API. Evaluators belong to generation reviews, independently of prompt template versions. Installing or editing an evaluator must not create a template version or alter prompt text.

## First evaluator: the existing pitch script

The user supplied this implementation in the parent workspace:

`../output/damage-c4-b4-run-20261018/analyze.py`

That path is relative to the `video-prompting` checkout, not an installed evaluator location. Preserve the original script and calibration evidence. Inspect the file in the current workspace before adapting it; another machine may not have this output directory.

The script depends on Python 3, NumPy, and FFmpeg. It decodes audio to 16 kHz mono float samples and estimates pitch without supplying the target pitch to the estimator. It includes a harmonic-based check intended to reduce octave errors from a loud second harmonic.

Its callable interface is currently `analyze(file)`, where `file` is a dictionary containing `path` and `targetMidi` (and optionally identifiers to carry into the result). Example input:

```json
{
  "path": "/absolute/path/to/a/local-generation.mp4",
  "targetMidi": 60,
  "jobId": "JOB_UUID",
  "assetId": "ASSET_UUID"
}
```

`C4` is MIDI 60. Frequency is `440 * 2 ** ((midi - 69) / 12)` Hz. Read the target from the **recorded generation's** variables, not today's prompt or template. Values may contain a frequency annotation, for example `C4 (261.63 Hz)`; parse and validate note and octave explicitly. Reject ambiguous or missing notes instead of guessing.

The source script's defaults are fixed in its code:

- Frame sampling: approximately 0.10–3.50 seconds, every 25 ms, subject to available audio.
- Sustained evaluation interval: 0.5–3.1 seconds.
- Match statistics: within 50 cents and within 25 cents of the exact target MIDI note.
- `stableTarget`: at least 80% of reliable voiced frames within 50 cents.
- Spectral checks: three fixed windows between 1.0 and 2.5 seconds.

Returned fields include `measuredHz`, `measuredNote`, `dominantNote`, `centsFromTarget`, `medianMatchesTarget`, `stableTarget`, `within50Pct`, `within25Pct`, `pitchClassMatchPct`, `medianConfidence`, `voicedFrames`, `noteCounts`, `spectralChecks`, and per-frame measurements. It returns an `error` for no reliable sustained voiced frames; decoding failures and very short/silent inputs can also raise exceptions.

The script's `__main__` is a historical batch workflow: it reads adjacent `files.json` and writes adjacent `pitch-results.json`. `--calibrate` also uses workspace-specific tone files. Do not run this entry point blindly as a single-take integration. Import its functions into a wrapper, pass an explicit local file and target MIDI, and capture the result separately.

## Proposed evaluator contract — not implemented yet

A registered evaluator should declare a stable ID, version, configurable settings, and a local entry point. Prefer a fixed executable and argument array with JSON on stdin/stdout; never interpolate prompt text or user settings into a shell command. The registration should identify required dependencies and have a checkable setup status. A missing dependency is a setup error, not a failed generation.

For pitch analysis, expose these settings:

```json
{
  "targetNote": "{note}",
  "start": 0.5,
  "end": 3.1,
  "toleranceCents": 50,
  "minimumMatchPercent": 80
}
```

These are **configuration inputs**, not the Python script's response. The current script does not accept these settings directly. The wrapper must resolve the note to `targetMidi`; a parameterized implementation must replace the hardcoded interval, statistics, pass threshold, and spectral windows consistently. Do not silently accept settings that the estimator ignores. Record the resolved settings with every run.

The runner should supply project, job, and asset IDs plus the resolved local media path. Resolve media through DAMAGE's own asset storage rather than accepting arbitrary paths in a public request. Apply a timeout, bound concurrency and output size, and report failures without blocking normal generation/review use. Analyze local output; do not upload media or submit a paid generation as part of installation or verification.

A normalized result should distinguish:

- `pass`: sufficient reliable voiced evidence meets the exact-note-and-octave match threshold.
- `fail`: sufficient reliable evidence exists but does not meet that threshold.
- `inconclusive`: insufficient voiced coverage, ambiguous evidence, or an unsuitable interval.
- Runner error: decoding, dependency, timeout, or process failure; do not assign Pass or Fail.

The existing script computes percentages over accepted voiced frames only. Define and test a minimum voiced-coverage requirement before enabling automatic Pass; a handful of accepted frames must not pass an otherwise silent clip. Preserve the full report and confidence information. `pitchClassMatchPct` alone must never pass a note one octave wrong. Distinguish a median note match from sustained matching throughout the interval.

Each stored run should include evaluator ID/version (and source hash), criterion ID, media identity, resolved settings, timestamps, status, measurements, and a report reference. A rerun creates a new analysis record rather than overwriting the prior evidence. Automatic results should remain distinct from manual review and human overrides. Bind completed results to the original job even if the user has selected another take.

## Agent installation and verification workflow

1. Inspect the project, its current checklist and the selected generation using the working local API. Identify the stable criterion ID for the intended check. Use the generation's recorded note and output asset, preserving other criteria and review results.
2. Inspect the supplied script and locate Python, NumPy and FFmpeg. Report actual dependency checks; do not assume a global Python installation includes NumPy.
3. Adapt the script behind the proposed single-file JSON contract, preserving its target-independent pitch estimator and harmonic correction. Leave the original batch script untouched.
4. Validate settings: recognizable note/octave, finite positive tolerance, percentage in 0–100, and `0 <= start < end` within available audio. Handle clips with no audio, silence, short duration, and decoding failures explicitly.
5. Verify against synthetic known tones, a wrong semitone, a wrong octave, silence, and a strong-second-harmonic example. Use any available original calibration tones as additional checks. Test that analysis does not mutate media, prompts, templates or existing review results. A tone calibration does not establish accuracy on every singing voice.
6. Register the evaluator only after the registry/runner exists. Attach it to the project criterion, with manual **Check now** and optional **Run when generation finishes** modes. Automatic checks should run once per completed asset/configuration, survive restarts without duplicate work, and expose retryable runner errors.
7. Run an authorized local take, inspect its report, and verify the displayed note, exact octave, match percentage and review linkage. Test manual mode first; enable automatic mode only when requested. Agent setup documentation must state which parts were actually verified.

## Working bridge before the evaluator runner exists

An agent can run a deliberate local analysis outside DAMAGE, then record an authorized assessment through the existing review API:

1. Get the project's checklist and the generation's review criteria.
2. If necessary, add a criterion to the project checklist, preserving its other entries. Preview/apply missing criteria with `jobId` so only the intended take is affected. Reuse an existing pitch criterion ID rather than creating duplicates.
3. Analyze the output with its recorded target note. Record a concise evidence summary in that criterion's comment. Keep a full report in a separately chosen analysis-output location; there is no evaluator-report storage API yet.
4. PATCH the generation's `/review` endpoint with the attached `criterionId`, a supported value (`pass`, `fail`, or `uncertain`), and the comment. Map insufficient evidence to `uncertain`; leave the result unchanged for a tool failure. Preserve existing manual assessments unless the requested review explicitly includes replacing them.

For example, after an actual analysis supports the numbers:

```json
{
  "criterionId": "EXISTING_PITCH_CRITERION_ID",
  "value": "pass",
  "comment": "Local pitch analysis: target C4, measured C4, 94.2% of reliable voiced frames within 50 cents over 0.5–3.1 s. Full report: <actual report location>."
}
```

The numbers above are illustrative, not measurements of a user's generation. Never claim this bridge installed a button, automatic check, or endpoint. When implementing the runner, update this guide, the API guide and agent discovery together so future agents can discover the real supported contract.
