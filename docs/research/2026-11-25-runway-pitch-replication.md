# AI Cappella: Runway pitch replication

Recorded 25 November 2026. Status: baseline prepared; no paid generations submitted.

## Why this study

The creator reports no successful pitch-control takes from 11 Kling generations, despite wording variations. Stop iterating on that condition for now and classify it as unsuccessful for this task and tested prompts. This does not establish that Kling cannot sing accurately in other conditions.

The audited DAMAGE project `eafe9005-8ef8-42a0-89c3-2ca9d7cb2924` currently contains 10 persisted Kling takes. All 10 completed generation, and all 10 failed the automatic exact-pitch threshold. Some had a median measured C4 but still failed sustained matching: a median note alone is not success. The reported eleventh attempt is not represented in that audited snapshot. Preserve this discrepancy until its job record is available; do not fabricate a result.

## Choosing the singer

Count independent completed takes with pitch reports; exclude 1080p renders derived from existing takes. Match subject description and assigned note across renamed prompts, rather than grouping solely by prompt title. Count the automatic report's exact-pitch pass/fail, not the overall manual approval or note-class result alone.

| Character and assigned note | Exact-pitch passes / assessed takes | Context |
| --- | --- | --- |
| Luca, A#4 | 5 / 6 | Four of five guided v24 takes passed; one later modular take also passed. |
| Cem, D4 | 9 / 12 | Multiple wording/settings variants. |
| Vivian, A4, original acne-scarring description | 8 / 11 | Other appearance descriptions are separate conditions. |
| Nadia, A#4 | 5 / 7 | The older ethnicity-labelled title alone was 4/4; including renamed prompts reveals two failures. |

These are retrospective selection aids, not controlled model-wide success estimates. Voice wording, templates and guide conditions changed within these totals. Choose Luca's guided v24 condition as the replication baseline: 4/5 exact-pitch passes, with original results retained.

Baseline guided job IDs (Singers project `751be4e7-5568-4ad2-a210-dad86543b4f5`):

- `c6d5f47a-57e3-42f6-8fd5-c92f1f52e48b`: pass, 95.1% exact matching frames.
- `46cd0b15-f83a-4603-991b-5f58c89d2e9e`: fail, 0%.
- `f4f8dda4-e399-450f-8226-8b9a0eaca288`: pass, 97.7%, 100% octave; selected source snapshot.
- `dfd67a97-a0cc-44a4-9360-3c750e7195db`: pass, 92.9%.
- `820724e0-ebee-4264-a9d4-55151dbcce33`: pass, 81.6%.

The additional modular success is `a52e01dc-21a7-4ece-b0a6-48e4bb5dc1da` (97.1%); its different voice wording and absent media guide make it a different condition.

## Prepared baseline

- Project: **AI Cappella — Runway Seedance pitch study** (`4e0eeb65-a6a9-43c9-97e6-e7f8db8ca3ed`).
- Prompt: **A#4 — Luca — Runway Seedance 2.5** (`2dbfdf32-dd5e-4e4e-829b-4d6e66d9217f`).
- Template v1: **Luca A#4 — guided replication baseline** (`e602ee96-98c5-4f10-ab85-a6e0d14103f3`). This is a new study template, derived from the recorded v24 take; it does not replace or revise the original template.
- Provider/model: Runway / `seedance2_5`.
- Settings: 4 seconds, 480p, 9:16, audio enabled, random seed (`-1` locally, omitted from Runway payload), ordinary generation rather than draft mode.
- Variables: note `A#4 (466.16 Hz)`; original Luca subject description; voice description `Unchanged middle tenor voice.`
- Media: one 2-second A#4 tuning tone bound to `@pitch`, copied into the new project's asset library (`fa9b4ba0-4b2e-4ec9-bf58-218faf281206`). No character image or voice sample.

The source used Real Human asset `asset-20261023025034-9d4f5`. Its downloaded preview and the existing local file `Pitch-A#4-466.16Hz-2s.wav` have the identical SHA-256:

`9af6a5c20ed174e20cb865eda37dcdf6608dde87239c650ac494b652df8658a1`

Runway cannot consume BytePlus Real Human IDs. The project-local copy preserves the audio bytes while changing transport. No provider upload occurred during preparation. The Runway prompt preview matches the recorded source take's submitted prompt **exactly**, including headings, expanded variables and `@Audio 1` references. Template defaults retain the selected values. Fresh section/prompt/template IDs isolate this study from old generations.

The project checklist was copied without past results. Note and octave remain separate, automatic pitch checks are retained, and vowel, timing, sound and visual checks still require their own evidence. Exact pitch evaluation uses the source configuration: 0.5–3.1 seconds, ±50 cents, at least 80% exact matches and 50% voiced coverage. Record coverage, note class, octave and exact match separately; do not use manual approval to conceal an automatic failure.

## Next test, when authorized

1. Run three independent takes of this unchanged baseline. Record all attempts, including provider errors, and retain executed prompt/settings/media identity.
2. Evaluate exact pitch, note class and octave separately; listen for vowel quality and guide-tone leakage. Keep timing and visual judgments separate from pitch accuracy.
3. If useful, run the same condition contemporaneously through ModelArk. Historical comparisons cannot isolate provider differences from model/service changes over time.
4. Then test guide removal as an explicit paired condition, alternating guided and unguided requests. Remove the guide-dependent wording as part of a recorded condition change, rather than leaving a missing reference.
5. Freeze the protocol before expanding to other singers. Do not tune wording midway through a three-take condition or treat reruns of a selected good take as independent confirmation.

Three takes are a pilot, not a reliable success-rate estimate. Preserve failures and report uncertainty. No requests, fixed seeds or automatic retry budget are authorized by this preparation-only instruction.

## Integration and validation

DAMAGE now exposes Runway Seedance 2.5 at 480p, 720p and 1080p, with local image/video/audio references and optional fixed seeds. Small references use data URIs; larger references use Runway's ephemeral upload flow when actually generating. Previews never upload or generate. BytePlus Real Human IDs remain blocked. This initial Runway route uses ordinary generation; its draft-enhancement workflow is not exposed.

Provider contract verified against [Runway's Seedance guide](https://dev.runwayml.com/learn/seedance-2-5-api), [input documentation](https://docs.dev.runwayml.com/assets/inputs/) and [official SDK request definitions](https://github.com/runwayml/sdk-python/blob/main/src/runwayml/types/text_to_video_create_params.py). Integration tests use mocked provider responses; they do not establish live provider generation quality or account/model availability. The prepared project has zero generation jobs.
