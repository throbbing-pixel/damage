# Checklist evaluators: agent setup and pitch analysis

## Implemented capabilities

DAMAGE has a built-in **pitch** evaluator (version `1`), an isolated local Python runner, per-take reports, and optional automatic checks for new generations. It does not execute arbitrary uploaded scripts or provide a generic evaluator plugin installer. Read [AGENT_API.md](AGENT_API.md#generation-review-checklists) for project checklist and manual review APIs.

Pitch checks belong to generation reviews, independently of prompt template versions. They never change prompt text or create a template version. Reports are separate from manual ratings: an explicit manual result takes precedence. Otherwise the latest completed pitch result contributes Pass / Fail / Can't tell to the checklist summary and review filters. Runner errors do not mark a take as failing.

## App settings

Open **App settings → Tools** for the installed tool catalog, readiness, implementation/version, dependency details, and checks configured for the current project. **Refresh status** rechecks dependencies without running an analysis. **Configure project checks…** opens the project checklist editor, including target note, time window, tolerances, automatic execution, and overall-failure behavior. This UI does not upload or install arbitrary scripts.

## Install and verify dependencies

The implementation is `evaluators/pitch/analyze.py`, adapted from the user's original `../output/damage-c4-b4-run-20261018/analyze.py`. The original batch script and its evidence remain untouched. The installed implementation preserves its target-independent YIN estimator and harmonic-based octave correction, while parameterizing evaluation settings and adding coverage checks.

From the repository root:

```sh
python3 -m venv .venv-pitch
.venv-pitch/bin/python -m pip install -r evaluators/pitch/requirements.txt
ffmpeg -version
```

FFmpeg must already be installed or supplied by a known local environment. The runner chooses `PITCH_PYTHON` when set, otherwise `.venv-pitch/bin/python` if present, then `python3`. It uses `PITCH_FFMPEG` when set, otherwise `ffmpeg` from PATH. Set overrides in the local `.env` and restart DAMAGE. Never commit the virtual environment or machine-specific executable paths. Inspect `GET /api/evaluators` to verify actual readiness, including Python, NumPy and FFmpeg; a missing dependency is a setup error, not a failed generation. The local development environment may use an existing NumPy installation through an isolated virtual environment with system site packages.

The fixed Python command receives JSON on stdin and writes JSON on stdout. No settings or prompt text are interpolated into shell commands. Only local generation media resolved by DAMAGE can be analyzed through the HTTP API. Execution is serialized outside the project mutation queue, with a 90-second process timeout, 60-second decode timeout and bounded output. Normal prompting and review edits remain available during analysis.

## Attach pitch analysis to the existing criterion

1. Inspect the project and `GET /api/projects/{projectId}/review-checklist`. Preserve all other criteria and reuse the stable ID of the binary "Correct note" criterion. Do not create duplicate criteria.
2. PATCH the complete criteria array back to `/review-checklist`, adding `evaluator` to that criterion:

```json
{
  "id": "EXISTING_CRITERION_ID",
  "name": "Correct note",
  "type": "binary",
  "expected": "{note}",
  "guidance": "Match the assigned pitch and exact octave.",
  "evaluator": {
    "id": "pitch",
    "version": "1",
    "automatic": false,
    "targetNote": "{note}",
    "start": 0.5,
    "end": 3.1,
    "toleranceCents": 50,
    "minimumMatchPercent": 80,
    "minimumVoicedPercent": 50
  }
}
```

The example is one criterion, not the entire PATCH body; submit `{ "criteria": [ ...all preserved criteria... ] }`.

3. For an old take missing this criterion, preview/apply the checklist with its `jobId` using the existing `/review-checklists` API and preview token. Other takes and their recorded criteria/results stay unchanged. Existing attached criteria can use the current project's evaluator configuration without replacing their recorded expected values.
4. In the UI, **Generations -> Checklist...** offers Manual / Pitch analysis per criterion, configuration fields and an automatic toggle. Saving persists project settings only. The generation review then offers **Check pitch**, status, measurements, the full analysis report and previous checks.

## Run a check and inspect evidence

```text
POST /api/projects/{projectId}/jobs/{jobId}/analyze-pitch
GET  /api/projects/{projectId}/jobs/{jobId}/pitch-analyses
GET  /api/projects/{projectId}/jobs/{jobId}/pitch-analyses/{analysisId}
```

POST body:

```json
{ "criterionId": "EXISTING_CRITERION_ID" }
```

The criterion may be omitted only when exactly one attached criterion has a pitch evaluator. Optional overrides are `targetNote`, `start`, `end`, `toleranceCents`, `minimumMatchPercent`, and `minimumVoicedPercent`. Overrides apply to that analysis only; every run records the resolved settings. The request cannot supply a file path, executable or command.

POST returns HTTP 202 with the queued/running analysis record. Poll the runs endpoint until the record reaches `pass`, `fail`, `inconclusive`, or `error`. Repeated submissions while an identical run is pending return that run; explicitly rerunning a completed manual check creates another historical record. Fetch the report only after completion; it includes measurements, frame data and harmonic diagnostics. The browser polls running analyses independently of provider connection state.

Resolve `{note}` from the **recorded generation's** variables, not today's prompt/template. `C4` is MIDI 60 and frequency is `440 * 2 ** ((midi - 69) / 12)`. Note values can include an annotation such as `C#4 (277.18 Hz)`; unrecognized notes are rejected, never guessed. The estimator supports target frequencies from 50 to 1200 Hz. An interval must start at or after zero, last at least 0.2 seconds and end within 120 seconds; an interval extending beyond available audio is inconclusive.

The analysis uses 25 ms frame spacing, the original confidence/RMS filtering, and exact-note-and-octave distance in cents. Pass requires at least eight reliable frames, configured voiced coverage, and the configured percentage of those frames within tolerance. Wrong octaves do not pass merely because their pitch class matches. Silence or insufficient evidence is inconclusive; decode, dependency and timeout failures are errors. Coverage is a reliability safeguard, not proof that the sung vowel or vocal identity is correct.

Each run records project/job/asset/criterion IDs, source hash, evaluator version, resolved settings and timestamps. Summary metadata is stored on the job; full reports live beneath that project's `analysis-reports/` directory. Use the API, not direct runtime JSON edits. Manual ratings/comments and existing report history are preserved. Reports remain bound to their original take even if selection changes while checking.

## Automatic mode and recovery

`automatic: true` opts this criterion into checks for **newly created** generations after it is enabled. It does not bulk-analyze older takes. Use Check pitch or the POST endpoint for existing outputs. New generations must include the criterion in their frozen checklist. Completed local videos, including reruns and final renders, are detected by a background scan approximately every five seconds, without requiring the Generations tab to be open.

Automatic checks deduplicate by media, criterion, resolved configuration and evaluator source hash. Failed analysis runs remain visible and can be retried manually; they do not automatically retry forever. Changing configuration/source can produce a fresh analysis for eligible takes. Queued/running checks resume after a server restart using the same analysis ID. Disabling automatic mode prevents new scheduling; already queued checks finish. Setup errors such as a missing recorded note are exposed on the take.

## Verification for agent changes

Run `npm run check` and `npm test`. Tests include synthetic correct tones, wrong semitone, wrong octave, silence, short audio, a loud second harmonic, manual override preservation, scope validation, asynchronous execution and automatic deduplication. Real estimator tests require the dependencies above and explicitly skip with a reason when missing; report skips rather than claiming calibration passed. Do not submit paid generations for setup or tests.

For a new estimator version, verify known tones and representative real singing separately. Inspect fundamentals and harmonics; strong second harmonics can mislead octave detection. Synthetic calibration does not establish correctness for every singing voice. Preserve the original implementation/evidence and update the source version, API discovery and this guide together. Future evaluator types should use an explicit registered contract rather than arbitrary script execution from the browser.

## Automatically fail overall review

A binary criterion can set `failOverallOnFail: true` in `PATCH /api/projects/{projectId}/review-checklist`. In Checklist setup this is **Automatically fail overall review when this item fails**. Pitch criteria also have **Run automatically for new generations** (`evaluator.automatic: true`). These are independent settings: manual or agent item failures can also trigger the overall failure policy.

When a new pitch report is Fail, or a manual/agent criterion value is changed to Fail, an enabled criterion sets `overallReview: "fail"`, `overallReviewSource: "checklist"`, and `overallReviewReason` to the criterion name. Explicit manual criterion ratings retain precedence over pitch reports. Inconclusive checks and analyzer/setup errors do not fail the review. Passing a check does not automatically pass or clear the overall review. A later explicit overall review change remains supported; another newly reported item failure may fail it again. Enabling the policy does not retroactively rewrite old review verdicts or analyze old videos.

## Separate note and octave checks

A pitch criterion may set `pitchMetric: "note"` and use the label **Note**. Its automatic result then compares pitch class independently of octave. Add a second binary criterion with `octaveOf: "SOURCE_PITCH_CRITERION_ID"` to derive **Octave** from the same analysis. No second decoding or analysis request is needed. Manual results retain precedence. Inconclusive/error evidence does not produce a pass. Ordinary pitch criteria without this option retain their original exact-note-and-octave semantics; leaderboard pitch success remains the original combined result.

New reports include `noteMatchPercent` (distance modulo 12 semitones, using the configured cents tolerance) and `octaveMatchPercent` (percentage of voiced frames in the target's scientific octave). Both use the same voiced-evidence requirements and required match percentage. Older reliable reports can derive these results from stored note counts; note-class fallback requires the original 50-cent tolerance, otherwise it remains uncertain until rechecked. This is an octave-band check, not a substitute for correct-note checking.

“No background sounds” is a manual binary criterion. Pitch analysis does not identify music, accompaniment, room noise or extra voices and never automatically passes this item.

For an explicitly requested update to existing frozen criterion definitions, `POST /review-checklists` can include `refreshCriterionIds: ["ID"]` in both preview and apply. This replaces only those existing definitions with the project's current definitions, adds missing criteria as usual, and backs up prior definitions in each affected job's `reviewCriteriaHistory`. Manual ratings, comments, reports and prompt snapshots remain untouched. Default calls remain additive. Use this only for an authorized criterion migration, not routine backfill.

Analysis notes display the target and measured pitch, then separate Note (ignoring octave), Octave, and Exact pitch (note + octave) results and match percentages. The recorded required-match threshold and voiced coverage are shown separately. A C5 performance can pass Note for a C4 target while failing Octave and Exact pitch. Inconclusive or missing historical evidence is labeled Can’t tell; this display does not change stored results or manual overrides.
