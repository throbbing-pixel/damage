# DAMAGE agent interface v1

Use the running local DAMAGE service at `http://127.0.0.1:4180`. The JSON API is the contract; `scripts/agent.mjs` is a thin client. An MCP adapter can wrap this API later without introducing another persistence path. Keep credentials in DAMAGE and never edit its runtime JSON directly.

## Discover and inspect

Run these commands from `video-prompting/`:

```sh
node scripts/agent.mjs discover
node scripts/agent.mjs projects
node scripts/agent.mjs inspect PROJECT_UUID
```

Discovery returns API version `1.0`, endpoint descriptions and a JSON Schema for prompt batches. Inspect returns project-owned asset/element keys, imported Real Human IDs, exact template versions with complete variable/reference definitions, and existing prompt names. It does not fetch provider catalogs or expose credentials. `DAMAGE_URL` may override the origin for local testing only.

## Import missing media

```sh
node scripts/agent.mjs import PROJECT_UUID /absolute/path/to/singer-closed.png
```

The command copies the file into that project's library using the existing media API. It returns the new asset ID. Supported types: PNG, JPEG, WebP, MP4, WebM, WAV, MP3; maximum 100 MB each. Import is not idempotent: inspect existing assets first, and record each returned ID so retries do not reimport files. It never uploads the file to a video provider.

## Plan a batch

Save a JSON plan using real IDs from inspection. This example has one item; a batch supports 1–100 items.

```json
{
  "batchKey": "singers-aahhh-12-v1",
  "templateVersionId": "TEMPLATE_VERSION_UUID",
  "items": [
    {
      "key": "singer-c4",
      "name": "Aahhh — C4",
      "values": {
        "note": "C4 (261.63 Hz)",
        "vocalized-sound": "AAAaaahhhh",
        "phoneme": "the open vowel /ɑː/, as in “father”"
      },
      "references": {
        "open": "local:OPEN_IMAGE_UUID",
        "closed": "local:CLOSED_IMAGE_UUID",
        "voice": "local:VOICE_WAV_UUID"
      }
    }
  ]
}
```

Use the template's exact variable names and allowed values. Every configurable reference must have an explicit mapping. Keys can be `local:UUID`, `element:UUID`, `human:ID`, or the literal `default` to deliberately retain the saved default. Fixed reference slots cannot be overridden. Do not infer missing singer assets or reuse another singer's references without user direction. Replacements affect media only: IDs and wording remain intact, and replacing an element's media detaches its previous owned text as documented in the template UI.

## Preview, inspect, apply

```sh
node scripts/agent.mjs preview PROJECT_UUID /absolute/path/to/plan.json
node scripts/agent.mjs apply PROJECT_UUID /absolute/path/to/plan.json PREVIEW_TOKEN
```

Preview is the default API mode. It validates every item, reference and expanded prompt without saving anything, freezing element drafts, uploading media or creating generation jobs. It returns the final reference mapping, expanded/submitted text, warnings and a `previewToken`. Errors identify the affected item; a failed batch creates no prompts. Invalid HTTP requests return 400, missing projects/templates 404, per-item validation errors 422, and stale previews or batch-key conflicts 409.

Review all items and warnings before applying. `literal_note` warns when timing/content contains a literal note alongside `{note}`; fix the conflicting source text in a new template version rather than leaving two pitch instructions. `reused_references` warns about repeated reference mappings across batch items. Read the full prompt, not only variable values; warnings are advisory rather than a substitute for review.

Apply requires the same JSON plan and the successful preview token. It revalidates the plan, rejects changed element/template inputs, pins element versions, and saves all new prompt records in one project write. It preserves the current composer and existing generations. Each created prompt records its template version, chosen values, reference bindings, batch and item key. Refresh DAMAGE or reselect the project to see externally created prompts; local edited drafts remain intact.

Retrying the same batch key and plan returns the original prompt IDs (`replayed: true`). Reusing that key with different inputs returns 409. Identical prompt names also block a different batch, so retries cannot quietly create another set. Deleted prompts are not recreated by replaying a batch. Keep the plan and result IDs for auditing.

The agent API intentionally has no generation action. Creating prompts does **not** authorize paid generation; use the normal UI or a separately authorized workflow to generate videos.

## Direct HTTP

`GET /api/agent/v1`, `GET /api/agent/v1/projects`, and `GET /api/agent/v1/projects/PROJECT_UUID` provide discovery and context. POST plans to `/api/agent/v1/projects/PROJECT_UUID/prompt-batches` with `Content-Type: application/json` and `Origin: http://127.0.0.1:4180`. Set `dryRun: false` and `previewToken` only when applying. The server retains its existing localhost and same-origin restrictions.

Templates store section text, `{placeholders}` and reference bindings, **not variable definitions, dropdown options, defaults or values**. These belong to each prompt. Saving omits variables, including when the source draft contains them. Applying or rolling back a template preserves the complete existing prompt variable configuration. Newly introduced placeholders remain unresolved until defined in that prompt; generation stays blocked until they have values. Creating a new prompt from a template requires explicit `values` for its placeholders and creates independent text variables, which can then be configured as lists or ranges on the prompt. Legacy template variable data is ignored; historical files and generations are not rewritten. Agent context exposes `placeholders` on templates.

Templates can be created/revised through the existing `POST /api/projects/PROJECT_UUID/templates` with `{name, draft, referenceInputs}`. Saving an existing name creates a new immutable version. Each reference setting is `{id: "open", defaultKey: "current"}` or a valid alternate asset key. Inspect the saved template again and use its new version ID in the plan. Preserve configured reference slots and reference defaults when revising unrelated wording. Keep variable configuration on each prompt.

## Handoff prompt for another chat

> Read `video-prompting/docs/AGENT_API.md` and use DAMAGE's agent CLI/API. Inspect the Singers project and its saved Aahhh template. Prepare the twelve note prompts using each singer's own open image, closed image and voice sample. Obtain each mapping from the supplied assets; ask for any missing files or ambiguous mapping. Check template warnings, especially any timing text that still hardcodes C4; correct that in a new template version if needed. Preview and verify all twelve prompts, then apply the validated batch once using a stable batch key. Preserve current drafts and existing generations. Do not submit paid video generations.

## Revising existing template instances

The composer toolbar shows the linked template title and version on one line. A saved-update notice and its open-saved action appear beside it only when saved inputs differ from both the current draft and its saved baseline. Matching current inputs suppress stale-baseline notices; object key order and implicit fixed/random seed modes do not count as input changes. Applying a template resets the local baseline to the applied content. Long template titles truncate to keep this row compact.

In Templates, choose a version and **Edit this template**. This opens a separate local draft, with element-owned content unlinked so edits cannot change the source elements. The composer shows an **Editing Template** banner and a purple background. Edits persist locally across refresh. Reopen the same version through **Templates → Edit this template** to resume its editing copy; template drafts are not listed among prompts. **Save new version…** opens the snapshot/diff confirmation and creates the next immutable version; editing alone does not publish a version. Older template editing copies are recovered locally as well. Choose that new version and **Update existing prompts…**, select the prompts, and preview. Each independent content edit requires an explicit keep/template choice, followed by another preview. Values, assets and generation settings stay with the prompt. Apply writes updated prompt drafts together and backs up their previous content. It never regenerates video or changes existing generation snapshots. **Previous prompt drafts…** reopens a backup as a local draft.

Agents can use `POST /api/projects/:projectId/template-updates` with:

```json
{
  "templateVersionId": "NEW_VERSION_UUID",
  "items": [{ "promptId": "PROMPT_UUID", "choices": {} }],
  "dryRun": true
}
```

Optional `items[].draft` includes a browser-window draft instead of the persisted prompt. Preview returns per-prompt changes, conflict keys, expanded text, validation errors, and a `previewToken`. Set each conflict key in `choices` to `keep` or `template`, then preview again. Apply the identical plan with `dryRun:false` and the latest token. A stale preview or unresolved conflict blocks the entire update. Inspect project state before retrying after an unknown apply outcome; an applied prompt already records the new version. Prior drafts are retained in `project.promptRevisions`. Reference ID additions/removals require manual mapping first; this update operation preserves the existing reference selections. Missing/invalid values must be corrected in the prompt before previewing again.

### Recording template revision changes

When saving a new version with `POST /api/projects/:projectId/templates`, include `changeNotes` (optional text, up to 4,000 characters) alongside `name`, `draft`, and `referenceInputs`. Record the actual edits and their reason, for example: `Replaced the literal C4 instruction with {note} in PERFORMANCE AND TIMING so each singer uses its assigned pitch. Preserved assets and other sections.` Notes belong to that immutable version, are returned in template listings and agent context, and appear in Templates and the bulk-update preview. Add new notes for each revision; do not alter old versions. The UI save dialog also includes a Revision notes field.

### Returning prompts to older template versions

Templates → select an older version → **Use version for current prompt…** opens a preview for just the active named prompt. **Change prompt versions…** also supports selecting multiple prompts; prompts moving backwards are unchecked initially. Applying uses the same conflict choices and backups as a forward update, preserving each prompt's variable values, media selections, and generation settings. Existing template versions and generation history are immutable. An older choice becomes the saved version; reopening the prompt does not upgrade it again.

Agents use the same `template-updates` endpoint with the older `templateVersionId` and `allowRollback:true`. Omitting that explicit flag continues to block backwards changes. Preview and apply the identical plan with its token; independently edited content still requires keep/template choices. Normal updates stay within the same template family. To switch a prompt to another template, select that prompt, choose the target in Templates, then use **Switch current prompt to this template…**. Review the automatic diff, resolve independent text edits, and apply. Agent plans require explicit `allowTemplateSwitch:true` for this operation. Version numbers from different families are not compared. Prompt variables, assets, settings, and historical generations remain intact; the original draft is backed up. Reference IDs must be compatible.

## Generation batches and automatic retries

`POST /api/projects/{projectId}/job-batches` submits video generation requests and may incur provider charges. Use only the prompt scope, request count and retry budget authorized by the user; do not call it for routine setup or tests.

A single-prompt request retains the existing `{ "draft": {...}, "count": 1 }` format. `count` supports 1-8 variations. To select another saved prompt, include its `promptId`. Optional `drafts: [{ "promptId": "...", "draft": {...} }]` supplies exact local draft snapshots for selected prompts; unrelated/duplicate overrides are rejected. Settings apply uniformly through `settings` (`provider`, `model`, `duration`, `ratio`, `resolution`, `audio`, `seed`, `seedMode`, `draftMode`). Prompt text, variables and reference bindings remain per prompt.

For all active prompts, use `allActive:true`, `count:1`, and `promptIds` containing **every current active prompt ID** from inspection. Archived/deleted prompts are excluded. A stale scope returns 409 rather than submitting unexpected requests. The batch supports 1-100 active prompts. All prompt content, variables and references are validated before any provider submission. Existing composer content is preserved when generating other/all prompts.

Optional `retryOnError:true` and `maxRetries:1` through `5` authorize that many additional attempts per initial request. Defaults are retries off and `maxRetries:0`. Each variation has its own bounded retry chain. The UI displays initial request count and maximum attempts including retries before submitting.

Retries apply to confirmed provider `failed` results and explicit validation/authentication/rate-limit submission rejections (HTTP 400, 401, 402, 403, 404, 405, 410, 413, 415, 422 or 429). Network failures, malformed/uncertain submissions and HTTP 408/409 and 5xx submission errors remain `submission_unknown` and are never automatically resubmitted. Cancellations, expiry, output download errors and checklist/pitch failures do not trigger new paid generations. Download failures are retried as downloads by the monitor.

The server monitors opted-in jobs without requiring a browser, saves each retry before submission, and restores monitoring after a restart. Retry delay starts at five seconds and doubles up to sixty seconds. Parent/child links prevent duplicate retries across polling/manual actions. Retries use the recorded prompt and references, with fresh review results; they do not edit prompts or templates. Preparation errors stop automatic retries and appear on the take. Job records include `retryPolicy.maxRetries`, `retryAttempt` (0 for the initial request), and `retryOfJobId`/`retryRootJobId` for automatic attempts.

## Generation review checklists

For agent-led script integration, pitch analysis, pitch runner setup, configuration, reports and automatic checks, read [Checklist evaluators](CHECKLIST_EVALUATORS.md). Pitch analysis is implemented; arbitrary evaluator plugin installation is not.

Review metadata uses the same localhost/Origin protections as the other project APIs. It never submits generations or edits the executed prompt.

- `GET /api/projects/{projectId}/review-checklist` returns the current project `criteria`. Existing projects initially use their latest saved template checklist as a migration fallback, including a soft-deleted version so deleting a template does not discard its review criteria. `PATCH` the same endpoint with `{ "criteria": [...] }` saves it independently, without creating or editing a template version. Each criterion has a stable `id`, `name`, `type` (`binary` or `score`), optional `expected` and `guidance`. Use `{note}` or other prompt variables in expected values/guidance. Retain an ID for the same check; use a new ID for a different meaning or type. An explicit empty checklist disables defaults. The old template checklist edit endpoint returns 410.
- `POST /api/projects/{projectId}/review-checklists` with `{ "dryRun": true }` previews missing criteria for all existing takes in this project, regardless of template. Include `jobId` to preview only one generation, and retain that same `jobId` when applying. Apply with `dryRun:false` and the returned `previewToken`. Stale previews return 409. This only adds missing criteria; it never overwrites an existing criterion, result, comment or prompt snapshot.
- `GET /api/projects/{projectId}/jobs/{jobId}/review` returns frozen `criteria`, `reviews` keyed by criterion ID, and general `notes`.
- `PATCH /api/projects/{projectId}/jobs/{jobId}/review` with `{ "criterionId": "pitch", "value": "fail", "comment": "Sharp after the attack." }` updates one criterion. Binary values are `pass` / `fail`; score values are numbers 1–5. Both accept `null` (Unreviewed) and `uncertain` (Can’t tell). Omitted fields retain their previous values. Comments are optional, up to 4,000 characters.
- `PATCH /api/projects/{projectId}/jobs/{jobId}` with `{ "notes": "..." }` updates general notes (up to 20,000 characters).

At generation time, criterion text is frozen with that prompt’s variable values. New generations, reruns and final renders snapshot the current project checklist and start unreviewed. Later checklist edits cannot silently change a take’s criteria or expected values. Templates no longer carry checklists into new prompts, and template updates do not change prompt checklists. Reviews are assessments, not automated audio/pitch verification; agents should record only results supported by their actual inspection.

## Active and archived project prompts

Prompts without `archivedAt` are active; archived prompts retain their content, revisions and generation history. Agent project context includes `archived` and `archivedAt` for each non-deleted prompt. Filter archived prompts out of active work.

Use `PATCH /api/projects/{projectId}/prompt-status` with `{ "promptIds": ["UUID", "UUID"], "archived": true }` to archive or `archived:false` to restore. The request validates all IDs against that project before writing; it never changes prompt text or deletes local drafts/media. The UI supports Shift-click ranges and Command/Ctrl-click selection in the project management dialog.

For template updates of active prompts, include `activeOnly:true` in the existing preview/apply plan and select only active prompts in the same template family. All affected prompts are previewed before applying. Archived prompts are rejected in this mode; an archive/restore change invalidates an earlier preview. Reference assets, variable values, generation settings and existing generations are preserved. Prompts whose version and inherited content already match are skipped; other template families require a deliberate mapping rather than an automatic overwrite.

For explicit next-version saves, `POST /api/projects/{projectId}/templates` also accepts `nextVersion:true`, `templateId`, and `expectedVersionId` (the latest saved version). Keep `name` as the base template name, without a version suffix. The server assigns the next number and returns 409 if another version was saved in the meantime. `nextVersion:false` creates a separate template and requires an unused name. Legacy requests omitting `nextVersion` retain the previous name-based versioning behavior.

## Deleting and restoring template versions

`DELETE /api/projects/{projectId}/templates/{versionId}` marks one version deleted; it does not remove its contents, dependent prompts, local drafts or generation snapshots. `GET /api/projects/{projectId}/templates` omits deleted versions; add `?includeDeleted=true` to inspect them. Restore with `PATCH /api/projects/{projectId}/templates/{versionId}` and `{ "deleted": false }`.

Deleted versions cannot be selected as the target for prompt creation, template updates, checklist updates or agent batches. They remain available internally as ancestry for existing prompts, so those prompts can still migrate to another version. Version numbers include deleted versions and are never reused. The template dialog provides **Show deleted versions** and **Restore version**; deletion requires confirmation. **Apply to active prompts…** uses the currently selected template version and the normal active-only preview/apply workflow.

The template-update UI previews automatically when opened and when selections or conflict choices change. Its content scrolls separately from the action footer. Prompts whose version and inherited content already match are returned in `skipped` with `reason: "already-current"`; they do not invalidate a preview or create revision backups. Reapplying the same version compares actual content instead of trusting the version label. Same-version reapplication and rollbacks surface local differences even in fields unchanged between the source and target templates, requiring explicit keep/template choices; ordinary forward updates retain unrelated local edits. A mixed batch can update older instances while skipping current ones. Actual independently edited text still requires an explicit keep/template decision.

The template UI no longer offers configurable reference slots or per-prompt reference pickers. Templates saved through the UI store their current reference bindings with `referenceInputs: []`; new prompts inherit those assets. The existing API reference-mapping fields remain supported for compatibility with older templates and agent plans, and older saved defaults remain intact.

### Overall take review and batch groups

Set an explicit overall assessment with `PATCH /api/projects/{projectId}/jobs/{jobId}` and `{ "overallReview": "pass" }` or `"fail"`; use `null` to clear it. This is independent of checklist scores and automated pitch results. Only set it from actual evidence. `GET .../jobs/{jobId}/review` includes `overallReview`. General notes remain at `PATCH .../jobs/{jobId}` with `{ "notes": "..." }`. The UI has one Notes section containing editable general notes plus preserved criterion comments and automatic pitch evidence; analysis evidence stays separate in storage so manual notes cannot overwrite reports.

The Generations UI is scoped to the currently selected active prompt, grouped by stable prompt ID and spanning every submission batch. Archived, deleted and other prompts retain their saved takes but are excluded from the visible list, selected-take details, totals and rerun actions. The wider prompt sidebar shows an orange spinner while that prompt has pending generations or analysis; otherwise its latest take shows a green reviewed-success light, purple failed-review light, red generation-error light or purple unapproved light. Prompt selection preserves the most recent Composer or Generations view, remembered across refresh; selecting a prompt from Assets returns to that most recent prompt view. Legacy takes without a prompt ID appear only when their recorded title matches an active prompt. The selected prompt’s history is always visible, has no fold arrow or collapse interaction, and shows its complete take history, newest first, without grouping by template version or limiting it to 20 rows. Each row opens that exact generation. The Take history dialog also retains the complete list. Rows show the recorded template version, one combined status and timestamp at the right. Per-version success/failure/error totals are not repeated on individual rows; favorite and upscale markers remain visible. Combined status is Error, Unreviewed, Succeeded, or Failed followed by the failed criterion names (including automatic/default attribution); Running is retained for pending work. A failed checklist item makes a take a failed review even without an explicit overall Fail. Explicit overall Pass from approval overrides checklist failures for displayed take status; removing approval exposes any failures again. The list gives the reason column the available width and wraps long failure reasons, with full text also available on hover. Succeeded requires completed generation and an overall passed review. Prompt subversions replace the Δ marker: the first recorded inputs for a template version show v15, the next changed inputs v15.1, then v15.2. Unchanged reruns keep the current subversion. Revisions are reconstructed chronologically within each stable prompt ID and template version from saved text, variable values, references and generation settings. Returning to an older template version continues its own revision sequence. Hovering the version shows the changes that started that revision. Review/status edits and prompt renames do not create revisions. No template versions or historical generation snapshots are rewritten. Agents can reconstruct the same mapping with `promptTakeRevisions(project.jobs)` from `public/generations.mjs`; map entries are keyed by job ID. The Take history link opens a standard scrolling dialog with all generations for that prompt, including renamed snapshots and older batches. Selecting an older take from the dialog opens its original video, executed prompt, reference snapshots and variable values without editing the current composer. The Variables used tab reads the take’s recorded variable values (falling back to its recorded defaults), never the current prompt. Details and the generation list share the available desktop height equally.

The history has static Version, Status and Generated column headers. The generated-date header and values align to the right, with matching scrollbar gutters on the fixed header and scrolling rows. History scrolls within the available space. Selected sections brighten throughout. Separators use a single thin border. The right panel displays full provider error details instead of review controls for generation errors. Completed takes show their failed checklist reasons at the top in a red Failed banner, including automatic-result attribution; detailed analysis evidence and notes remain preserved below.

History starts directly with the Version, Status and Generated columns, without a separate history title, take count, top border or prompt/review/error summary strip. Generations still retain internal `batchId` and retry ancestry for auditing and API compatibility; these do not partition the UI. Opening the Generations view does not autoplay a take; explicit take selection plays the video when the Video tab is active. Completion sounds wait for eligible automatic pitch checks, including the gap before a check is queued. The success bell waits for automatic checks to pass, independently of manual approval. Failed or inconclusive reviews use a descending sad beep; generation, setup and analysis errors use a distinct three-tone error alert. When completions coincide, errors take priority over failed review, then success. Historical takes predating automatic-check enablement do not wait for a check that will not be scheduled.

Use `POST .../jobs/{jobId}/retry` with `{ "reviewRetry": true }` to rerun a take explicitly marked `overallReview: "fail"`. This submits a paid generation, so obtain generation authorization first. It snapshots `retryReason` from the failed criteria and take notes, preserves `batchId`, and records `retryOfJobId`. Existing retries are returned idempotently. In the selected-prompt UI, **Rerun failed reviews** targets only the latest attempt per prompt when it is a completed failed-review leaf, skipping recovered, active, passed, and already-retried takes. Read the ancestry to count attempts; each attempt retains its own review and evidence. It does not automatically rerun future review failures.

**Rerun errors** uses the same retry endpoint with an empty body for the selected prompt’s latest failed, expired or cancelled attempt without output assets or existing retries. The bulk rerun buttons are currently hidden. The selected-take header offers **Rerun this take** beside **Download video**, using that take’s original prompt, settings and references. Unconfirmed submissions are excluded from batch reruns because their individual retry flow requires explicit confirmation.

Binary checklist criteria support an optional `defaultValue: "pass"` or `"fail"`. Omit it for Unreviewed. This default is frozen into each generation’s criteria and used only when no manual value or automated result exists; pending/error analysis does not show a default as a completed result. Applying a checklist remains additive and never replaces existing criteria or review results. The review UI uses thumb toggles; clicking a selected thumb clears its explicit value. Scores use five ascending bars; clicking a bar sets 1–5 and clicking the selected bar clears the score. The overall review has a single approval toggle, without a separate thumbs-down. **Approve this take** explicitly sets `overallReview:"pass"` (green); clicking Approved clears approval. Other completed takes remain purple until approved, while generation errors remain red. Defaults and passing automatic checks do not approve a take. Binary checklist criteria support `failOverallOnFail: true`. Configure it independently from a pitch criterion's `evaluator.automatic: true`; use the existing project checklist PATCH and preserve all other fields. New manual/agent item Fail values and completed failing pitch reports apply this policy. Overall review metadata includes `overallReviewSource` and `overallReviewReason`; the read-review endpoint returns these fields. Passing/uncertain/error analyses do not auto-pass or auto-fail a take, and explicit item ratings override automated evidence. See `docs/CHECKLIST_EVALUATORS.md` for semantics.

Review cells use green Passed and violet Failed review badges; generation errors remain red, which remain legible on muted takes. Prior attempts never become the current prompt status.

Workspace tabs sit at the top; the editable prompt title, Variables, Templates and Generate video controls live inside Prompt Composer. Generation completion sounds are configured from the header’s App settings button and remain enabled by default.

App settings includes Pause live updates, a browser-local preference that suspends generation, analysis and connection polling, including focus-triggered refreshes. Explicit actions and autosaves remain available; server-side generation and analysis continue. Uncheck to resume.


## Prompt leaderboard

Open **Generations → Prompt Leaderboard** to compare template versions across active project prompts. Scores give each singer/prompt equal weight: the first selected-check pass among the first three completed independent takes scores 100, 75 or 50; no pass within three scores 0. Additional retries cannot reduce that singer's contribution. Provider errors and upscaled final renders do not consume attempts. Missing/inconclusive/error pitch evidence in the relevant early attempts leaves a score pending. A singer with fewer than three failures and no pass is provisional. Any incomplete project coverage makes the whole comparison provisional; complete comparisons rank first, then score.

The leaderboard offers checklist-item checkboxes and remembers the selection per project in this browser. A take passes only when every selected check passes; any selected failure fails it, while missing/unreviewed/uncertain results remain pending. Score criteria have a selectable minimum (default 4/5). Results follow the checklist's automatic evidence, manual overrides, and recorded defaults; overall approval does not override selected criteria. Selecting no items leaves all outcomes pending. No recorded reviews or automatic test settings are changed. The initial selection uses pitch and octave checks when available, otherwise binary checks.

`checklistOutcome(job, selections)` accepts `[{id, minScore?}]`; `pitchLeaderboard(project, selections)` uses these outcomes throughout scoring, prompt summaries, and first-pass selection. Omitting selections retains the legacy combined exact-pitch calculation.

`pitchLeaderboard(project)` in `public/pitch-leaderboard.mjs` returns this derived read-only view. It separates template families/versions, exact authored wording, and provider/model/duration/resolution/aspect/audio/draft settings. Singer variable values and media bindings can differ within a cohort. Local variant numbers are assigned chronologically within each template version and are distinct from per-prompt history subversions. Each row includes first-take success, success within three, eventual coverage, tested coverage, request count and error count. Pitch outcomes use the most recent terminal pitch analysis for that exact take asset, independently of overall manual approval. Existing criteria and take records are never rewritten.

Selecting a version exposes per-prompt scores and a recorded-take selector. Variable values/defaults and compiled text come from that generation snapshot. Exact `submittedPrompt` is preferred; older reconstructed snapshots are labeled explicitly. Different character/note inputs remain separately inspectable for every take. This view does not generate media or run new checks.

The per-version active prompt summary is ordered by the first observed passing take over its complete history (first try, second, third, etc.), then prompts without passes by increasing failure count. It shows failures before first pass, total selected-check passes/failures, pending results and provider errors. This uncapped summary does not change the capped leaderboard score. Recorded variables from the first passing take (or latest take without a pass) are visible per prompt; additional distinct variable sets remain inspectable, with a compiled-prompt button opening the associated recorded snapshot.

To edit saved prompt variables without changing template text or media, PATCH `/api/projects/{projectId}/prompts/{promptId}` with `{ "variables": [...], "expectedVariables": [...] }`. Read the saved prompt first and supply its unchanged variables as `expectedVariables`; stale inputs return 409. Preserve other variable definitions and values. A successful edit stores the previous draft in `promptRevisions` with reason `variable-update`. This never submits generations or rewrites historical takes. Browser-local dirty drafts remain independent; do not discard a human's unsaved edits.


Right-click a prompt in the sidebar and choose **Duplicate prompt** to copy its current local content, variables, reference bindings and template ancestry into a new active prompt. The original and all generation history remain unchanged. The duplicate receives a new prompt ID and a unique “— copy” name. Agents can POST `{draft?: CURRENT_DRAFT}` to `/api/projects/{projectId}/prompts/{promptId}/duplicate`; omitting the override uses the saved draft, latest recorded take, or an empty draft. It never runs a generation or creates a template version.

In Generations, select a take and choose **Load prompt** beside **Rerun this take**. This opens the take's recorded sections, variable values, pinned references, template version and generation settings as an editable local draft for its original prompt. An edited current draft requires confirmation and remains separately accessible in the prompt list. Cancel keeps the composer unchanged. Loaded history remains selected after refresh and is not upgraded to the latest saved/template content. Historical element content starts unlinked so editing it cannot overwrite reusable elements. The take, saved prompt and its review/analysis records remain unchanged; this action never submits a generation or creates a new named prompt. Generate normally when ready to use the restored draft.


In Generate Video, **Run all prompts** displays all active prompts checked by default. Uncheck prompts to exclude them; previews, request counts and submissions use only checked prompts. Empty selection cannot generate. The server's all-active batch plan accepts optional `selectedPromptIds` containing a nonempty unique subset of active IDs, while `promptIds` still records the complete active scope for stale-selection validation. One initial request per selected prompt remains enforced. Omitting `selectedPromptIds` keeps the existing all-active behavior.

The sidebar's small off-white dot means a prompt has at least one completed take/error in its newest submission batch not yet inspected; unseen older submissions do not keep it lit after the latest submission has been inspected. Inspection is persisted and stays cleared across refresh; the colored latest-status light stays independent. Explicitly clicking a take in the history list/dialog records inspection. Visiting Generations alone does not. `PATCH /api/projects/{projectId}/jobs/{jobId}` accepts `{ "inspected": true }`, saving an outcome fingerprint and timestamp independently of playback or review approval. Already watched legacy videos count as inspected. A changed generation outcome becomes unseen again; other uninspected takes keep the dot visible. Inspection persists across browsers/refreshes through the project API.

When changing a note with a matching audio guide, the saved-prompt PATCH can atomically include `assetAliases` and the original `expectedAssetAliases` alongside `variables` and `expectedVariables`. A stale reference set returns 409. Preserve each recipient's binding IDs and unrelated references while replacing only the intended media fields. Input edits record `draftUpdatedAt`: clean browser drafts can advance to these changes, while dirty drafts expose an explicit Open latest saved action. Renaming alone does not replace local content.

To initialize an empty named prompt or deliberately replace its complete content, PATCH the same endpoint with `{ "draft": COMPLETE_DRAFT, "expectedDraft": ORIGINAL_DRAFT_OR_NULL }`. Read the prompt first; use `null` only when it has no saved draft. A missing or stale expected draft returns 409. Do not combine a complete draft with individual variable/reference updates. The server validates the draft, retains the named prompt's ID and canonical title, and backs up any previous saved draft with reason `draft-update`. Sections, variables, references, settings and template ancestry are taken from the submitted draft; preserve any fields you intend to keep. It does not modify source elements, templates or historical takes, or submit generations. Clean browser drafts advance to changed saved content; dirty local drafts remain recoverable through Open latest saved.

When loading a generation, **Discard drafts and load prompt** removes the source prompt’s other local draft records in the current browser window and opens one explicit historical snapshot. It preserves other prompts, other windows, saved server revisions and generation evidence. **Keep draft and load prompt** retains the previous behavior.

Local WAV/MP3 audio references use the same Dropbox hosting and expiring-link cache as MP4 references when generating with BytePlus. Prompt previews validate and compile @Audio labels without uploads. Hosting failure prevents provider submission.

## Text-only functional elements

Elements may contain prompt sections without an asset. Create them with `POST /api/element-library` using `{projectId, name, referenceId, snippet: "", sections: [{title, text}]}` and omit `source`. Attach with `attachLibraryElement` from `public/prompt-state.mjs` so each section retains its element binding and stable source-section ID. These elements are versioned and snapshotted like media-backed elements, but send no media to the provider. Template variables inside their sections remain per-prompt values; editing linked section wording changes the shared element.

For text-only elements, use ordinary text in sections, not `@element-id` media mentions. Keep `snippet` empty to avoid generating an asset-style reference-role prefix. Empty local reference slots still block generation; a text-only element must contribute nonempty section content. Verify each new batch with a preview and preserve the original prompts and generations.

### Browser draft storage

Window draft books, local revision backups and active-draft selections use the `damage-drafts` IndexedDB database (`books` store). On startup DAMAGE copies legacy `damage-drafts:*` localStorage entries and removes each only after its IndexedDB transaction commits. Other settings stay in localStorage. Window/project keys and recovery behavior are preserved. Writes are ordered, pending writes trigger the leave-page guard, and explicit persistence waits for completion. Storage failures retain the in-memory edit, show `NOT SAVED`, and allow retry; never clear browser data as a quota workaround.

### Runway provider settings

Discover current models and connection state with `GET /api/config`; credentials belong in Connections or the local `.env` (`RUNWAYML_API_SECRET`), never prompt records or agent plans. For Runway use `provider: "runway"`, `model: "gen4.5"` (2–10 seconds) or `"gen4_turbo"` (5/10 seconds), `resolution: "720p"`, `audio: false`, `draftMode: false`, and `seed: -1` for random or a fixed unsigned 32-bit integer. Turbo requires exactly one local first-frame PNG/JPEG/WebP image; Gen-4.5 also accepts no image. Images must be 512 bytes–10 MB. Text-only output supports 16:9/9:16; image output additionally supports 1:1, 4:3, 3:4 and 21:9. These models do not support video/audio references or BytePlus Real Human IDs. Content-only elements remain usable.

`POST /api/projects/{projectId}/prompt-preview` compiles without uploading or submitting a job. Runway receives section headings and expanded variables, with image aliases rendered as “the first-frame image”. Compiled text must be no longer than 1,000 UTF-16 code units. Validate each batch prompt before requesting paid generation. Image uploads occur only for submission or payload export, use ephemeral Runway URIs, and are refreshed for reruns. Jobs keep provider `runway`, task ID, settings, media/element snapshots and the exact submitted prompt. Existing batch, polling, review, download and retry routes apply; never automatically retry `submission_unknown`.

Kling 4.0 setup: use `provider: "runway"`, `model: "kling_4"`, `audio: true`, `seed: -1`, `draftMode: false`, 3–30 seconds, 720p/1080p, and 16:9/9:16/1:1/21:9. This integration currently supports text-to-video only: leave media references empty. Content-only element sections are supported. The compiled prompt uses DAMAGE’s 10,000-character limit, rather than the 1,000-character Gen-4 limit. Prompt previews and `/api/agent/v1` prompt-creation batches do not submit paid generations. `/job-batches` submits paid video requests and requires user authorization. A configured Runway key is required only to generate. Kling audio is always enabled, so no `audio` field is sent to Runway. The selected resolution maps to pixel `ratio` values; unsupported `resolution` and `seed` fields are omitted.

## Seed planning and reproducible reruns

For models that accept seeds, DAMAGE allocates a concrete unsigned 32-bit seed before provider submission and stores it in each job's `draft.seed`. This applies to both `POST /jobs` and `/job-batches`. Preview/payload inspection does not allocate or persist seeds. Models without seed support (currently Higgsfield and Runway Kling 4.0) retain provider-controlled randomness; their jobs explicitly record `seedSelection.mode: "provider-random"` with `seed: null`. Never claim to reproduce their unknown seed.

`provider-random` delegates randomness to the service (Runway omits the seed; ModelArk sends -1). No concrete seed is invented or promised for replay; reruns keep service randomness unless explicitly requesting a new DAMAGE seed.

`settings.seedMode` on a generation batch (or `draft.seedMode` on a single job) accepts:

- `random`: DAMAGE chooses a concrete seed per take. Duplicate draws within one prompt's batch are discarded. `draft.seed` may remain `-1` in a saved composer/template preference; the submitted job snapshot always contains the allocated seed.
- `provider-random`: let the service choose for every take; no concrete seed is allocated locally.
- `sequence`: set a nonnegative `seed` as the start. Three requests starting at 12345 submit 12345, 12346, 12347. Each selected prompt starts from the same value, allowing matching seeds across prompt variations. Reject overflow before uploads/submission; do not wrap around at 4,294,967,295.
- `fixed`: use the same nonnegative seed for every take.

Backward compatibility: requests omitting `seedMode` infer random for `seed:-1`, and fixed for a nonnegative seed. Job `seedSelection` records `mode`, the concrete `seed` (or null for service randomness), and, for sequences, `startingSeed` and zero-based `index`. These are seeds submitted to the provider, not a guarantee of deterministic output across providers or model changes. Automatic per-take seed allocation is not treated as an authored prompt subversion change; actual seeds remain visible in take details.

A normal `POST /api/projects/{projectId}/jobs/{jobId}/retry` reuses the recorded seed, including automatic error retries. Optional `{ "newSeed": true }` selects a different concrete seed, preserves text/media/settings and records the originating job. Deduplication still applies: one rerun per source take; select its descendant for another attempt. Reruns of legacy jobs with an unknown seed allocate a new seed and record `originalSeedUnknown:true`; the original number cannot be reconstructed. Unsupported models reject `newSeed:true`. Final renders derived from draft tasks must reuse their original draft, so change the seed by rerunning the source draft instead.

Seed modes are preferences, not authorization to generate. Continue to obtain explicit scope/count/retry authorization and use mocked providers for tests.

## Reversible generation rollback

To remove invalid experimental takes from active history and leaderboard results without deleting evidence, POST `/api/projects/{projectId}/job-archives` with `{ "jobIds": ["..."], "reason": "D4 target used a C4 guide" }`. Select exact project-owned IDs; every generation and analysis must be finished. The operation atomically moves complete take records (including reviews, seeds, input snapshots and analyses) into `project.jobArchives` and returns an archive ID. Media files, assets, prompts and templates remain unchanged. To restore all records once, POST `{}` to `/api/projects/{projectId}/job-archives/{archiveId}/restore`. Restoration is idempotent. Inspect current state before retrying an archive request after an unknown response; active IDs are removed by the first successful archive.


### Identifying individual takes

Generations and the full-history dialog show separate **Version** and **Take** columns. The details title combines them as `v1.12 · t1`. `promptTakeRevisions(project.jobs)` returns `take` and `takeLabel` in addition to the existing revision label. Take numbers count attempts, including errors and reruns, within that prompt's exact displayed revision. Changed inputs start a new subversion at take 1; returning to a template version with unchanged inputs continues its revision's count. Automatic random/sequence seed allocation follows the existing subversion rules. Review edits, favorites and title changes do not renumber takes. Equal submission timestamps use batch ordering and stable IDs. Identifiers are reconstructed from recorded jobs; this does not rewrite prompt versions or generation snapshots.

Hover a `{variable}` token in a composer section or heading to see its current prompt value (or its prompt default when empty). Undefined variables are identified in the tooltip. This is a read-only preview and does not replace placeholders.


## Prompt groups

Groups are project-local named sets of existing prompt IDs. They do not copy prompt content or generation history. Prompt Manager supports **Save active as group…** and **Add selected to group…** (choose a new or existing group); Cmd/Ctrl and Shift selection work as before. Checking a group restores its members, unchecking archives them. Mixed groups show an indeterminate checkbox and active/total count. Membership may overlap: changing a shared prompt's activation affects all groups containing it. Ungrouped prompts are untouched. Existing archive/restore remains available.

- `GET /api/projects/:projectId/prompt-groups` lists `{id,name,promptIds,createdAt,updatedAt?}`.
- `POST .../prompt-groups` takes `{name,promptIds}` or `{name,activeOnly:true}` to snapshot the current active set. Creation does not change activation.
- `PATCH .../prompt-groups/:groupId` takes `{addPromptIds}` (idempotent additions), `{active:true|false}`, and/or `{name}`. Validation is atomic and project-scoped. Returns `{group,groups,prompts}`; `prompts` contains changed activation records.

Turning groups on/off never submits generations or rewrites drafts, templates, assets, or historical takes. For controlled tests, duplicate prompts through the duplicate API, validate the compiled content, archive the copies initially, and group the originals and each treatment separately. The duplicate API also accepts optional `{name,archived:true}` to create a named inactive test copy in one write without briefly activating it. Keep evaluation-only variables when needed for checklist target resolution, but verify that those values are absent from the compiled experimental prompt.

## Historical project copies and visibility

`POST /api/projects/{id}/checkpoint-copies` accepts `{name, cutoff, promptIds}`. It creates a new project with the selected prompts restored from their latest recorded generation at or before the ISO timestamp. It copies finished generation history up to that point, relevant templates, and independent local media files. Prompt/job/asset IDs remain stable inside the new project; project ownership and local URLs are remapped. Character names are retained with historical note assignments. The original is unchanged. Copies reject unfinished history and linked-element/entity snapshots until independent element cloning is implemented. Automatic paid retries are disabled on copied historical jobs. The response is the new project; preserve its ID and inspect before retrying an uncertain response to avoid duplicate copies.

`PATCH /api/projects/{id}` with `{hidden:true}` hides a project from the default sidebar; `{hidden:false}` restores it. This does not delete or alter prompts or generations. **Show hidden projects** in the sidebar makes hidden projects accessible. All projects remain available through the API.

## Custom analysis tools

App settings → Tools → Add tool registers Python or HTTP checklist tools. See [CHECKLIST_EVALUATORS.md](CHECKLIST_EVALUATORS.md#registering-your-own-tool) for the protocol and APIs. Preserve existing criteria/results. Registration does not authorize running unrelated scripts or sending media to an unapproved destination.

The Prompt Leaderboard includes an **All active prompts** scope checkbox, enabled by default. Unchecking scopes ranking to the selected active prompt. The choice persists per project in the browser. Both scopes exclude archived/deleted prompts and retain the existing wording/settings variant grouping and selected-check scoring.
