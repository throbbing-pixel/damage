# From a prompt to a reviewed take

[Return to the quick start](../README.md#quick-start) · [Storage](STORAGE.md) · [Checklist evaluators](CHECKLIST_EVALUATORS.md)

## What to reuse

| If you want to reuse… | Use | Example |
| --- | --- | --- |
| A character, prop, location or direction | An element | `@singer` with a portrait and performance notes |
| A prompt structure with a few changing inputs | A template | A performance section containing `{note}` |
| The same settings and wording as a particular generation | The take’s recorded inputs | Load its prompt or rerun the take |

### Elements and references

In **Assets**, import an image, video or audio file, then choose **Create Element** to give it a title and an `@id`. An element can also contain text alone. Attach it to a prompt and use its exact `@id` in the sections that refer to it. The final wording depends on the service, so expand **Preview prompt** before submitting.

Edits autosave to a working version. Using an element in a prompt freezes that version. Later edits preserve the earlier description and media. Copy an archived version to start a separate element with its own history.

### Variables and templates

Type a placeholder such as `{note}` in a section heading or body. The name must start with a letter. After that, use letters, digits, underscores or hyphens, up to 48 characters in total.

**Variables** lets you define text, a choice list or a numeric range for the current prompt. Use **Expanded prompt preview** to check substitutions. A default can fill an empty value. Unknown variables and missing required values block generation.

**Templates → Save current prompt as template** captures sections, placeholders, reference bindings and generation settings. Each new prompt gets its own entries for the placeholders. If the original prompt used a choice list or a numeric range, configure those controls in the new prompt’s **Variables** panel.

Save a new template version with revision notes when the wording changes. Preview the differences before applying it to existing prompts. **Previous prompt drafts** lets you reopen a draft saved before a template update. Earlier generations retain the inputs they used.

## Model and reference options

These are the options exposed by the adapters in this checkout. Account permissions and model availability depend on the service.

| Service and model | Duration | Reference and audio controls |
| --- | --- | --- |
| Runway Seedance 2.5 | 4–30 s | Local image, video and audio references. 480p, 720p or 1080p. |
| Runway Gen-4.5 | 2–10 s | Text or one first-frame image. Silent output. |
| Runway Gen-4 Turbo | 5 or 10 s | Requires one first-frame image. Silent output. |
| Runway Kling 4.0 | 3–30 s | Text only, audio on, 720p or 1080p. No seed control. |
| BytePlus ModelArk Seedance 2.5 | 4–30 s | Image, video and audio references. Optional 480p draft and linked 1080p final. |
| BytePlus ModelArk Seedance 2.0 and 2.0 Fast | 4–15 s | Up to nine references. |
| BytePlus ModelArk Seedance 1.5 Pro | 4–12 s | One reference. |
| Higgsfield Seedance 2.5 | 4–30 s | Text or local image, MP4 and WAV references. No seed control. |

- **Runway** accepts a [developer key](https://dev.runwayml.com/). For Gen-4.5 and Turbo, keep the expanded prompt within 1,000 characters, including headings. Use a local PNG, JPEG or WebP image between 512 bytes and 10 MB. Text-only Gen-4.5 uses 16:9 or 9:16.
- **BytePlus** uses a [ModelArk key](https://ai.byteplus.com/ark/region:ap-southeast-1/apikey) for generation. Its Real Human library uses separate access credentials and a resource project. Those authorized asset IDs work only through BytePlus. For local MP4, WAV or MP3 references, select a [reference host](STORAGE.md#connect-a-destination) first. DAMAGE renews expiring links and reuses existing uploads.
- **Higgsfield** uses the [complete API key](https://open.higgsfield.ai/api-keys). DAMAGE chooses text or reference generation according to the attached files.

Local imports support PNG, JPEG, WebP, MP4, WebM, WAV and MP3 up to 100 MB per file. Each model can impose tighter limits. **Export model request** prepares a real payload and may upload references. Use **Preview prompt** to inspect wording without uploading media.

## Batches and seeds

Choose **Generate video** to open the settings. For a single prompt, request up to eight takes. **Run all prompts** submits one request per checked active prompt with the same generation settings. Review the selection and price before submitting.

Where the model supports seeds, **Advanced settings** offers four choices.

| Choice | What DAMAGE records |
| --- | --- |
| Random per take (DAMAGE) | A concrete random seed for each take |
| Random per take (service) | The service chose the seed. Its value may be unavailable. |
| Increment per take | A sequence beginning at the starting seed |
| Same seed for every take | One fixed seed across the requests |

For a matched comparison, keep the model, references, settings and seed constant and change one input. Repeat with additional seeds to see whether the effect persists. A matching seed does not guarantee identical output.

For a BytePlus Seedance 2.5 draft, enable **480p draft** before submission. After it succeeds, choose **Render 1080p final** within seven days. A regular 480p take is ineligible. The final is a separate paid request linked to the draft.

## Costs and retries

A project budget counts attempts from when you first set the limit. Editing the amount keeps that start date. Disabling it ends the period. The budget uses recorded charges when available and estimates otherwise. It cannot account for activity outside the project.

- **Runway.** Estimates use the [list rates](https://docs.dev.runwayml.com/guides/pricing/) bundled with DAMAGE. Seedance video references use a conservative allowance of 30 seconds of input video. **Sync Runway usage** matches [request tags](https://docs.dev.runwayml.com/usage/request-tags/) containing opaque project and attempt IDs. Recent charges can take time to appear. Sync includes refunds. Older untagged attempts can only be repriced for comparison or reconciled manually.
- **BytePlus and Higgsfield.** Enter an estimate per output second in **Budget & rates**, including any input surcharges. Rates are specific to model, resolution and draft mode. BytePlus can also estimate from reported completion tokens when you supply a rate per million tokens. New rates apply to future attempts.
- **Manual charges.** In **Attempt ledger**, choose **Edit** to enter a verified charge, including zero for a refund. Clear the field to restore automatic pricing. A missing price appears as unpriced and hides unit costs for that group.

**Re-run on error** can create additional billable attempts after confirmed generation failures. A download problem calls for **Refresh status**. If a submission is uncertain, check the provider console before rerunning it. DAMAGE retains the estimate until you reconcile the charge.

## Reading the leaderboard

Select the checklist items that define a passing take. Each scored prompt has equal weight. The first pass earns 100 points on take one, 75 on take two or 50 on take three. Three misses earn zero. Errors and derived 1080p finals do not use one of those three chances. Later successes still count toward eventual passes.

Pending checks can leave a prompt unscored. Provisional groups appear separately so you can see how much evidence supports a score. Expand a prompt to inspect recorded variables and the compiled text.

The leaderboard divides the variant’s request costs by takes passing the selected checks. The project cost report uses overall approvals. For example, a singer could hit the right note while looking away from the camera. That take could pass the pitch check and fail the overall review.

## Documenting a decision

Choose **Recording stops → Add stop** or **+ Stop** in the checklist or leaderboard. Add tags, a finding and a talking point. Use **Capture tab** or paste a screenshot after checking it for sensitive information.

**Return to view** reopens the selection using current project data. **Saved evidence** preserves the earlier summary and optional still. **Export log** downloads chronological Markdown. Screenshots stay in the project folder and are included in project snapshots.

A **Decision** stop holds new submissions, final renders and retries. Requests already submitted can finish. Resolving the last open decision allows scheduled retries to resume.
