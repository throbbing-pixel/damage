# Damage

Damage is a local video prompting studio, named for the Iain M. Banks reference, using Outbreak's dark teal panels, mint controls, typography and compact inspector layout. No runtime dependencies. Node 22+.

```sh
git clone https://github.com/secretfeature/Damage.git
cd Damage
npm start
```

Open **http://127.0.0.1:4180**. This is Damage's fixed address; shell and `.env` `PORT` values are ignored. Outbreak defaults to 4173. Damage tests use temporary directories and OS-assigned ports, so they can run alongside both apps.

For the original local checkout, run commands inside its existing `video-prompting` folder. That folder is retained so media, projects and `.env` stay in place.

`npm start` starts Damage in the background and returns. Running it again reuses the existing Damage process. `npm run status` checks it, `npm stop` stops it, and `npm restart` reloads code and `.env`. `npm run dev` is the foreground alternative. These commands identify this Damage checkout before stopping any process. If another app occupies 4180, Damage reports a conflict instead of killing it or selecting another port. Logs are in `.run/damage.log` (ignored by Git).

The background process survives closing this chat or terminal. After a computer restart, run `npm start` again; no login service or system-wide port reservation is installed. This is a dedicated application convention, so unrelated tools should not explicitly be assigned 4180.

Run `npm test` for storage, request validation, server identity and HTTP integration checks; `npm run check` for syntax checks.

## Workflow

1. Create a project. Import images, video or audio using the import button or drag-and-drop.
2. Select an asset to preview it, rename it, add comma-separated tags, or move it between Inbox, Approved assets and Archived assets. Archive is reversible. All assets excludes archived items.
3. Write a prompt. Type `@` to select an approved image, or use its **+ Reference** button. `@image1`, `@image2`, etc. map to the ordered reference attachments. Seedance 1.5 uses one image as its first frame; 2.0 supports up to nine image references.
4. Choose model, duration, aspect ratio, resolution, audio and seed. Drafts autosave; **Save shot** creates a reusable snapshot. Shots can be reloaded from Saved shots. Tags and search filter the library.
5. **Generate video** submits to BytePlus. Activity polls the current project's queued/running tasks every ten seconds while the app is open. Reopening a project resumes polling. Successful videos download into its Inbox with prompt/settings provenance. Review and approve the result; failed downloads can be retried with Refresh status.

## BytePlus setup

Copy `.env.example` to `.env` and add `ARK_API_KEY` from your [BytePlus ModelArk account](https://ai.byteplus.com/ark/region:ap-southeast-1/apikey). Run `npm restart`. The key stays server-side; `.env` is ignored by Git. A configured key is not proof of account/model access; BytePlus validates it on submission. Generate spends the account's credits. Nothing is submitted automatically merely by writing a prompt or saving a shot.

Uses the [official ModelArk task API](https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api) and [Seedance tutorial](https://docs.byteplus.com/zh-TW/docs/modelark/video-generation-tutorial). The first version offers Seedance 2.0, 2.0 Fast and 1.5 Pro at 480p/720p. It supports text and approved image inputs. Imported audio/video are review-library assets; audio/video reference input and first/last-frame pairing are future work. Provider validation errors appear in Activity. An interrupted submission is recorded as uncertain and is never automatically resubmitted; check the provider console before creating another paid task.

## Storage and boundaries

Everything lives under `data/projects/<project-id>/`: `project.json`, `inbox/`, `approved/`, `archived/`. Import copies bytes; moving an asset moves the stored copy. Original source files are never changed. Rename changes the display name; stored filenames are stable unique IDs. The server binds to loopback and checks Host and mutation Origin headers.

**Back up the full `data` directory to preserve media and metadata.** Export project manifest downloads metadata only, not media, and is not an importable backup in this version. Export BytePlus request includes base64 reference images and can be submitted separately. Imported media limit: 100 MB each. Generation image limit: 10 MB each. This is a single-user local app; multi-user synchronization, remote hosting, bulk selection, custom folders, and manifest import are not implemented.

Tests use temporary directories and a mocked BytePlus adapter. Live generation requires your credentials and has not been verified against a paid account.
