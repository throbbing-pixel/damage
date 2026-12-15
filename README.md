# Damage

**What worked? What changed? What did it cost?**

DAMAGE is a local video prompting studio for comparing prompts, reviewing generations and tracking what it costs to get a usable take. The name comes from “What’s the damage?” Requires Node 22+ and has no runtime dependencies.

```sh
git clone https://github.com/secretfeature/damage.git
cd Damage
npm start
```

Open **http://127.0.0.1:4180**. This is Damage's fixed address; shell and `.env` `PORT` values are ignored. Outbreak defaults to 4173. Damage tests use temporary directories and OS-assigned ports, so they can run alongside both apps.

For the original local checkout, run commands inside its existing `video-prompting` folder. That folder is retained so media, projects and `.env` stay in place.

`npm start` starts Damage in the background and returns. Running it again reuses the existing Damage process. `npm run status` checks it, `npm stop` stops it, and `npm restart` reloads code and `.env`. `npm run dev` is the foreground alternative. These commands identify this Damage checkout before stopping any process. If another app occupies 4180, Damage reports a conflict instead of killing it or selecting another port. Logs are in `.run/damage.log` (ignored by Git).

The background process survives closing this chat or terminal. After a computer restart, run `npm start` again; no login service or system-wide port reservation is installed. This is a dedicated application convention, so unrelated tools should not explicitly be assigned 4180.

Run `npm test` for storage, request validation, server identity and HTTP integration checks; `npm run check` for syntax checks.

## Workflow

1. Create a project. Edit its title in place; Enter or clicking away saves, and Escape cancels. Use the center workspace tabs for Prompt Composer, Assets and Generations. Import images, video or audio from Assets using the import button or drag-and-drop.
2. Select an asset to preview it, rename it, add comma-separated tags, or review it in the asset library. Previous Approved/Archived media remains available in All assets; folder controls have been removed.
3. Create a named prompt with the + button beside Drafts. Prompts are listed beneath the selected project. Add notebook sections with optional headings; insert, delete and reorder sections as needed.
4. Drop an asset from the Assets tab into the Elements tray on the right to create a tile. Its @ID defaults to a filename-derived name, without the extension; duplicate names get a numbered suffix. Drop onto an existing tile to swap its asset while retaining its @ID. Desktop images and videos are copied into this project and added to the asset library. Pasting text into a section or heading creates empty tiles for missing @IDs, automatically converting uppercase, accents, numeric starts and overly long names to valid IDs in the text. Existing drafts are normalized when opened, without duplicating existing mappings. Rename inline to update exact mentions across sections and headings. Selecting a tile or a mapped library asset highlights its exact @references in section text and headings while preserving editing. Select a tile to enable the top trash button; deletion is blocked while its @ID appears in prompt text or headings. The + button still creates an empty element. Real Human is an asset category with draggable authorized sources. Draft elements persist across refresh; reuse across projects is deferred.
5. Working drafts persist locally in browser storage and survive refreshing their prompt window. They stay dirty until used in a generation. Opening a prompt from Generations warns about unsaved changes and keeps the prior draft in Drafts, where it can be restored. New generation snapshots do not rewrite earlier history.
6. **Generate video** opens a dialog with model, duration, aspect ratio, resolution, audio and seed settings. Review the cost estimate before submitting to the selected service. Generations polls queued/running tasks every ten seconds while the app is open. A spinner shows active work; green/red lights flag completed/failed takes for review. Successful videos download into Inbox with the exact sections, asset aliases and settings used. Review and approve the result; failed downloads can be retried with Refresh status.

## What’s the DAMAGE?

Open **What’s the DAMAGE?** in the header for a project report and an exportable attempt ledger. The price in **Generate video** opens the same report. You can compare prices before adding a service key. Check the initial estimate, maximum with automatic retries and available budget before submitting.

- **Budget & rates** sets an optional USD limit for attempts made from that point forward. Changing the limit preserves the start date. Disabling it ends that budget period. DAMAGE reserves possible retries and checks the budget before batches, reruns and final renders. With a limit active, an unpriced request is blocked. This local estimate cannot guarantee a provider invoice or track spending outside the project.
- **Compare results** groups costs by service, model, prompt, revision, template, element or batch. Cost per delivery and cost per approval include all attempts in the group, including errors, retries, finals and archived jobs. Approval means an overall pass. Element groups overlap. The leaderboard uses passing takes under the selected checks, excluding derived finals from the pass count. It keeps its existing first-pass scoring.
- **Attempt ledger** displays the original estimate alongside the charge. A manually verified amount, including zero, takes precedence over synced usage. Clear the entry to restore automatic pricing. Missing amounts stay unpriced and suppress unit costs. Failed or uncertain attempts retain their estimates until reconciled. Observed elapsed time includes provider polling delay.
- **Sync Runway usage** reads [usage by request tag](https://docs.dev.runwayml.com/usage/request-tags/). Runway submissions carry opaque project and attempt IDs. Usage updates hourly. Sync replaces prior amounts with net reported credits including refunds. USD uses the [published credit value and list rates](https://docs.dev.runwayml.com/guides/pricing/). Older Runway attempts are repriced for comparison only. Video references use a conservative 30-second input allowance. Images and audio references add no Seedance surcharge.
- **BytePlus and Higgsfield** use your per-output-second estimate by model, resolution and draft mode. Include any extra input charges in that rate. An optional USD per million tokens rate uses [BytePlus task usage](https://docs.byteplus.com/en/docs/modelark/get-video-generation-task-api) after completion. Rates are saved with new attempts. Enter verified charges from provider billing records in the ledger.

## Video services

Copy `.env.example` to `.env` and add `ARK_API_KEY` from your [BytePlus ModelArk account](https://ai.byteplus.com/ark/region:ap-southeast-1/apikey). Run `npm restart`. The key stays server-side; `.env` is ignored by Git. A configured key is not proof of account/model access; BytePlus validates it on submission. Generate spends the account's credits. Nothing is submitted automatically merely by writing a prompt or saving an element.

Damage rechecks its local connection every five seconds and whenever the tab regains focus. An already-open page will therefore change from **Setup** to **Configured** after the server restarts with a newly saved key; a manual reload is no longer required.

Uses the [official ModelArk task API](https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api) and [Seedance tutorial](https://docs.byteplus.com/zh-TW/docs/modelark/video-generation-tutorial). Seedance 2.5 is the default for new projects: model ID `dreamina-seedance-2-5-260628`, 4–30 seconds, 480p/720p/1080p, and up to 30 image, 10 video and 10 audio references (50 total). Existing drafts keep their selected model. Seedance 2.0, 2.0 Fast and 1.5 Pro remain available with their previous limits. It supports local images and authorized Real Human image/video/audio references through `asset://` URIs; local MP4 and audio references use the selected reference host before submission. Type @ in a section and press Enter to insert the first visible suggestion; Shift+Enter keeps a newline. Provider validation errors appear in Generations. An interrupted submission is recorded as uncertain and is never automatically resubmitted; check the provider console before creating another paid task.

The UI and saved drafts use a provider ID plus a provider-owned model ID. The server exposes a provider registry and routes submit/status operations through the ModelArk, Higgsfield or Runway adapter while preserving projects, review status and prompt history.

## Storage and boundaries

Media, named prompt metadata and generation history live under `data/projects/<project-id>/`: `project.json`, `inbox/`, `approved/`, `archived/`. Import copies bytes; moving an asset moves the stored copy. Original source files are never changed. Rename changes the display name; stored filenames are stable unique IDs. The server binds to loopback and checks Host and mutation Origin headers.

Open **App settings → Manage storage** to configure Dropbox, Cloudflare R2, Amazon S3, Backblaze B2 or a custom S3-compatible endpoint. Choose independent destinations for BytePlus reference links, automatic element backups, project snapshots and separate video copies. Existing Dropbox connections keep their current folders.

**Back up the project** to preserve media, versions, review evidence and working drafts saved in this browser. Store the recovery ID separately. Restore creates a new project. The default local snapshot shares the same disk, so use a second destination for device failure protection. A project JSON export alone cannot recover media.

See [Storage and recovery](docs/STORAGE.md) for permissions, transfer behavior, limitations and the adapter contract. Storage usage and optional estimates appear under **What’s the DAMAGE? → Storage**.

Tests use temporary directories and a mocked BytePlus adapter. Live generation requires your credentials and has not been verified against a paid account.

## Credentials in Connections

Open Connections to edit the generation API key, BytePlus Access Key, Secret Key, and resource project. Existing values load from the local `.env` into masked fields. Save credentials writes `.env` with owner-only permissions, preserves unrelated entries, and updates the generation connection without restarting. Use Real Human library beside Import assets to browse active authorized assets, refresh their previews, and inspect their asset:// generation references. Select the Real Human asset category and drag an authorized asset onto an element. Generation checks that the provider asset remains active before submitting its asset URI.

## Dropbox configuration

Connections > Configure Dropbox opens a dedicated dialog. Save a generated access token for testing, or app key, app secret and refresh token for persistent access. Test connection saves the fields and checks the account. Settings load from `.env`; Dropbox saves preserve ModelArk settings. The media folder defaults to `/DAMAGE`, relative to the root accessible to your Dropbox app. Enable `account_info.read` for the check; video hosting needs `files.content.read` and `files.content.write`. If these scopes were added after connecting, reconnect Dropbox to authorize them.

## Reusable Elements

The Elements category in the Assets view holds reusable elements with a title, default @ ID, asset, reference snippet and ordered prompt sections. Create Element makes an empty element and selects it in the large detail area above the category tabs. This editor stays open when switching between Project assets, Real Human and Elements, allowing assets to be dragged from the tray into its preview. Prompt content and asset/backup options expand in place. Selected library cards are highlighted. Use Command/Control-click to toggle multiple selections or Shift-click for a range; the first selected element stays in the detail editor. Drag a selected group into the prompt tray to add one tile per element, along with its snippets and sections. Group drops create new tiles, while single-element drops onto existing tiles offer asset-only or asset-and-prompts replacement. The prompt tile keeps its own @ ID (for example, @subject), independent of the element default. Snippets and section self-references map to that prompt ID. Reapplying an element replaces its injected sections rather than duplicating them. Prompt edits stay local to that prompt; library edits are saved separately.

Each element has a stable UUID visible in its editor. Local working copies live at `data/projects/element-library/<element UUID>/config.json`, with a UUID-named current media file. Edits autosave into one dirty working version, including the asset, snippet and sections. Attaching that dirty version to a prompt freezes its config and media under `archive/<version UUID>/`. Reusing an unchanged version creates no new archive. The next edit starts a new dirty version while older prompt bindings keep their frozen content. Config, version, media and section IDs survive title changes as appropriate. Generations store exact element version snapshots, and their media can be read from those archived versions even after the original import is gone. Select a linked prompt tile and use the pencil beside the trashcan, or double-click the tile, to inspect its pinned version.

When enabled, element backups write configs and media under `<destination>/elements/<element UUID>/`, including archives. Backups upload media and archives before publishing the current config. A failed backup leaves the local copy intact and reports pending status; Retry backup republishes all files. Successful uploads are cached to avoid uploading unchanged archives on each edit. This backup covers reusable element assets; existing project imports and generations remain in their existing local storage.

Copies contain only the selected current or archived version, with fresh element/config/version/media/section UUIDs and no inherited history. Real Human copies preserve the original provider authorization ID while assigning new internal storage IDs. Hide an element to remove it from the library tray; Show hidden reveals it. Existing prompt bindings continue to work when their library element is hidden.

## Existing history

Elements now live in each prompt draft as asset mappings, including empty placeholders. Generations capture the IDs and assets used at submission. Earlier element library records in `data/projects/elements.json` remain preserved, but the reuse and scope controls are no longer shown.

Previous entity records and saved shots remain on disk. Opening legacy history converts entity descriptions into plain named sections and its image references into prompt asset aliases without changing the original history. Existing direct prompt aliases can be promoted to an element using Create element.

Local MP4/video assets can be dragged into or onto element tiles and previewed. Before BytePlus generation or exporting a model request, selected local MP4 references upload to `<reference host>/<project ID>/references/<asset ID>.mp4`. The uploaded file is reused, including after restarting DAMAGE. Temporary download links last four hours and are renewed when fewer than ten minutes remain, without re-uploading the file. A remotely deleted file is uploaded again when renewing its link. Hosting caches are separate for each storage identity. Local originals remain in the project; drafts/history store asset IDs, not expiring URLs. Invalid prompts and disconnected generation services do not upload media, and hosting failures stop before BytePlus submission. WebM references must be converted to MP4 first. Real Human sources retain their authorized `asset://` IDs.

## Seedance 2.5 draft-to-final rendering

Enable **480p draft** in Generate video for Seedance 2.5. This sends the native `draft: true` flag and locks resolution to 480p. After the draft succeeds, its Generations card offers **Render 1080p final**. The final request sends only the original `draft_task` ID and output settings; BytePlus reuses the original prompt, references, seed, audio, duration and aspect ratio. Both tasks are billed independently. Draft IDs expire after seven days, and ordinary 480p generations cannot be finalized through this flow. The final is a separate history entry linked to its draft and does not overwrite the current composer. Repeated clicks reuse an existing final task, including uncertain submissions.


### Higgsfield API

In Connections, paste the complete API key from https://open.higgsfield.ai/api-keys into **Connect API key** and save credentials. It is stored in the local, ignored `.env` as `HF_API_KEY`; provider calls remain server-side. Saving a key indicates configuration, not verified account access. Select **Higgsfield → Seedance 2.5** in Generate video.

This integration supports text-to-video and reference-to-video, chooses the operation based on attached references, uploads local PNG/JPEG/WebP/MP4/WAV media through Higgsfield signed URLs, and imports completed takes into the project. Batches and element/prompt snapshots work with either provider. BytePlus Real Human asset IDs cannot transfer to Higgsfield. Higgsfield Seedance 2.5 currently exposes neither our native draft finalization nor a seed field, so those controls are unavailable. API billing/account access is separate from the website subscription.

Contracts checked against the official [text-to-video](https://open.higgsfield.ai/models/bytedance/seedance-2.5/text-to-video/api-reference), [reference-to-video](https://open.higgsfield.ai/models/bytedance/seedance-2.5/reference-to-video/api-reference), [uploads](https://docs.higgsfield.ai/docs/concepts/file-uploads), and [request lifecycle](https://docs.higgsfield.ai/docs/concepts/requests) documentation. Automated tests mock the provider; authenticated generation needs an account key and a user-initiated request.

### Runway API

Open **Connections**, paste a [Runway developer API key](https://dev.runwayml.com/) under **Runway**, and save credentials. It stays server-side in the ignored `.env` as `RUNWAYML_API_SECRET`. Saving configures the connection; account access and API credit balance are checked by Runway when a request is submitted. Select **Runway** in Generate video.

- **Gen-4.5** (`gen4.5`): text-to-video or one first-frame image, 2–10 seconds.
- **Gen-4 Turbo** (`gen4_turbo`): one first-frame image required, 5 or 10 seconds.
- **Kling 4.0** (`kling_4`): text-to-video with native audio, 3–30 seconds, 720p/1080p, 16:9/9:16/1:1/21:9. DAMAGE currently exposes no media references or seed selection for this model. Audio is always enabled. Output size uses Runway's pixel-based `ratio`; unsupported `seed`, `audio` and `resolution` fields are omitted. Contract: [Runway Kling 4.0 guide](https://dev.runway.com/learn/kling-4-0-api). Text is limited to DAMAGE's existing 10,000-character combined prompt limit.
- Gen-4.5 and Gen-4 Turbo generate silent video at the model's native resolution (the UI calls this 720p). Text-only Gen-4.5 supports 16:9 or 9:16. Image input also supports 1:1, 4:3, 3:4 and 21:9, mapped to Runway's exact pixel dimensions.

For Gen-4.5 and Gen-4 Turbo, the compiled prompt, including section headings and expanded variables, must fit 1,000 UTF-16 code units. Prompt aliases pointing at the image compile to “the first-frame image”; Runway does not use BytePlus's numbered reference tags. Supported first-frame files are local PNG/JPEG/WebP, at least 512 bytes and no larger than DAMAGE's 10 MB image limit. Video, audio and BytePlus Real Human references are rejected before upload. Text-only elements can still supply prompt sections. Seed −1 omits the API seed so Runway chooses a random one; fixed seeds are supported. Seedance draft-to-final rendering is unavailable for these Runway models.

Image submissions use Runway's signed multipart uploads and ephemeral `runway://` URIs. DAMAGE uploads again on a new submission or rerun to avoid expired references; previews never upload. Batches, reruns, status polling, review checks, executed-prompt snapshots and local video downloads use the existing Generations workflow. Ambiguous submissions are preserved as uncertain and never retried automatically.

Implemented against Runway's [API reference](https://docs.dev.runwayml.com/api/), [input rules](https://docs.dev.runwayml.com/assets/inputs/), [upload protocol](https://docs.dev.runwayml.com/assets/uploads/) and official SDK types. Tests use mocked provider responses; no paid generation is part of verification.

## Prompt variables and templates

Use `{note}` (letters first, then letters, digits, underscores or hyphens) in a section heading or body. DAMAGE detects new placeholders and opens a variable editor. **Variables** beside the prompt title manages the current values and definitions: text, a choice list with one option per line, or a numeric minimum/maximum/step. Values autosave with this window's prompt draft. Required values and unknown placeholders block generation; defaults are used when a current value is empty. The expanded prompt preview shows the result before submission. Linked elements retain their literal placeholders, so changing a prompt value does not change the element.

Use **Templates → Save current prompt as template**, then choose a version, name the new prompt and supply its variables. Templates belong to the project; saving the same name creates a new immutable version. A template preserves sections, reference bindings, variable definitions/defaults and generation settings, and pins referenced element versions. Creating from a template uses defaults instead of carrying over the previous prompt's current values, and creates independent section/binding IDs. Swap reference assets in the new prompt afterward. Generations retain their variable definitions, selected values, template source version, original section text and the exact expanded text sent to the provider. Existing generations are unchanged. This does not submit batches of variable combinations or invoke an AI agent.

When saving a template, check **Configure @id when creating a prompt** for each reference that should be selectable in new prompts. Its **Default asset** can keep the current selection or use another project asset, imported Real Human asset, or element's media. Unchecked references remain fixed. Creating from the template shows only configured references, preselected to their saved defaults, with the option to choose different media. Prompt IDs and text stay unchanged. Replacing an element's asset makes its existing owned text prompt-local; the source element remains unchanged. Keeping the current element preserves its links. Defaults and configurable slots are stored with each immutable template version; older templates without these settings keep their references fixed.

## Agent interface

Agents can inspect projects and exact template versions, import local media, preview fully mapped prompt batches, and create prompts with retry protection through `/api/agent/v1` or `node scripts/agent.mjs`. See [the agent API guide](docs/AGENT_API.md) for the schema, example plan and a copyable handoff prompt. This interface creates prompt records only; paid video generation remains separate. For agent-led setup of analysis scripts, see [the checklist evaluator guide](docs/CHECKLIST_EVALUATORS.md), including the implemented pitch-analysis runner, automatic checks and setup instructions.

### Imported assets and generated takes

Imported media remains in each project's existing asset folders. Generated videos are stored in `data/projects/<project-id>/generations/` and appear in Generations, not the asset library or element asset picker. Starting the local server moves older generated files into this folder without changing asset IDs or take references. Before moving anything, it preserves the original metadata as `project.before-generation-storage.json` in the project folder; the migration is repeatable.

The asset grid initially shows 48 items, with **Show more assets** for the rest. Images load lazily; videos use a lightweight icon and load in the selected preview when clicked. Unchanged refreshes preserve the existing asset grid instead of rebuilding its media nodes.

### Recording stops

Choose **Recording stops → Add stop** from a project, or **+ Stop** inside the checklist or Prompt Leaderboard. Add a title, searchable tags, findings and a talking point. For a still, use **Capture tab** and select the DAMAGE tab, or paste a screenshot into the form. Review the preview for private information before saving. The browser stops sharing after capture. Stills are stored locally as JPEGs.

**Return to view** navigates to the current prompt, take, tab and leaderboard selection. It never rolls back a draft or changes a review. Rankings and checklist settings are live. Use **Saved evidence** for the earlier summary and optional screenshot. Save checklist edits separately before navigating away. Mark each shot recorded when done. **Export log** downloads chronological Markdown with identifiers and screenshot filenames. Images remain in the project folder beside recording-stops.json, separate from project.json.

A **Decision** stop pauses new submissions, final renders and manual and automatic retries in this project once saved. Already submitted batches continue. Resolve every outstanding decision to release the hold. Previously scheduled retries may then resume. Recording stops alone do not pause generation.
