<p align="center">
  <img src="public/damage-logo.svg" width="86" height="86" alt="">
</p>

# DAMAGE

**What worked? What changed? What did it cost?**

DAMAGE is a local studio for making and comparing AI-generated video. Write a prompt once, vary the parts you want to test, and review each take against the same checklist. Every new take keeps the text sent to the model, its references, settings and available seed.

The name comes from asking *“What’s the damage?”* If you generate eight takes and keep one, the cost of that shot includes all eight.

[Watch the walkthrough on YouTube](https://www.youtube.com/watch?v=VGqYrZFabc8) · [Try an example](#try-it-without-spending-credits) · [Storage and recovery](docs/STORAGE.md) · [Agent API](docs/AGENT_API.md)

## Quick start

Use **Node.js 22.14 or newer** with npm. DAMAGE has no runtime packages to install. The features below are on the release-prep branch.

```sh
git clone --branch codex/public-release-prep https://github.com/secretfeature/damage.git
cd damage
npm start
```

Open [http://127.0.0.1:4180](http://127.0.0.1:4180). The server runs in the background on that fixed address. Use `npm run status` to check it, `npm restart` to reload it or `npm stop` to shut it down.

## Try it without spending credits

Can a singer hold the note you ask for? Start by checking what the model would receive. You can do this entire exercise without an API key.

1. Create a project called **Pitch test**. Click **+** beside **Prompts** and name the first prompt **E4**.
2. In **Prompt Composer**, add a section and paste this prompt.

   ```text
   A solo singer faces the camera in a quiet studio.
   She sings a steady “ah” on {note} for four seconds.
   Keep the camera still. No accompaniment.
   ```

3. When **Create variable** opens, enter `E4` as the **Current value** and click **Apply variable**.
4. Choose **Templates → Save current prompt as template**. Name it **Solo singer** and save. From that version, create a second prompt named **G4** and enter `G4` for `{note}`.
5. Open **Generate video**, select **Run all prompts**, then choose **Runway → Seedance 2.5**, four seconds and 480p. Turn on **Generate audio**. Expand **Preview prompt**. You should see two prompts that differ by one note and a cost estimate for both.
6. Click **Cancel**. Opening the dialog and previewing the prompts are free. Confirming generation with a connected service submits paid requests.

To try a visual variation, use `{lighting}` or `{camera_move}`. To keep a character consistent across prompts, create an **Element** with a reference image and reusable description, then reference it by its `@id`. [More on prompts, elements and seeds](docs/PROMPTING.md)

## What’s the DAMAGE?

Open **What’s the DAMAGE?** in the header to review project costs. Choose **Budget & rates** to set a limit before generating.

| Question | Where to look |
| --- | --- |
| What could this batch cost? | **Generate video** shows the initial estimate, the maximum with retries and the available budget. |
| What did a usable take cost? | **Compare results** divides all attempts’ costs by the number of overall passes. Compare prompts, versions, models and providers. |
| Which charges are confirmed? | **Attempt ledger** separates estimates, reported Runway usage and manual entries. Export the rows as CSV. |
| How much media am I keeping? | **Storage** shows project size, rejected takes, snapshots and optional cost estimates. |

A limit starts when you enable it. DAMAGE reserves estimated retry costs and blocks unpriced or over-budget requests while the limit is active. Provider bills can differ. [How pricing and reconciliation work](docs/PROMPTING.md#costs-and-retries)

## Connect a video service

Click **Setup** or **Configured** in the header to open **Connections**. Add a key for the service you want to use. You can also copy [`.env.example`](.env.example) to `.env`, fill in the relevant key and run `npm restart`.

| Service | Models available in DAMAGE | Key |
| --- | --- | --- |
| Runway | Seedance 2.5, Gen-4.5, Gen-4 Turbo, Kling 4.0 | `RUNWAYML_API_SECRET` |
| BytePlus ModelArk | Seedance 2.5, 2.0, 2.0 Fast, 1.5 Pro | `ARK_API_KEY` |
| Higgsfield | Seedance 2.5 | `HF_API_KEY` |

**Configured** means a key is present. Check account access and credit balance with your provider. [Model and reference options](docs/PROMPTING.md#model-and-reference-options)

## Review and compare takes

In **Generations → Checklist**, define what counts as a good take. For the singing example, score the note and octave separately. Review manually or install the optional [pitch evaluator](docs/CHECKLIST_EVALUATORS.md) with Python, NumPy and FFmpeg.

The **Prompt Leaderboard** shows how often each variant passed on the first take, within three takes or eventually. It also shows the cost per take that passed your selected checks. [See how scores and costs are calculated](docs/PROMPTING.md#reading-the-leaderboard).

Use **Recording stops** to save a view, screenshot, finding and talking point. Export a Markdown log for a walkthrough. A [decision stop](docs/PROMPTING.md#documenting-a-decision) pauses new submissions and retries while existing requests continue.

## Keep your work safe

DAMAGE runs on your computer. Project files and media live in `data/projects/`. Working drafts live in the browser. Keep `.env`, project data and exported requests private.

- **Back up** through **App settings → Manage storage**. Keep the recovery ID. **Restore a project** makes a separate copy, including saved drafts from the browser that created the snapshot.
- **Choose destinations** for references, elements, snapshots and new videos. Local disk, Dropbox, Cloudflare R2, Amazon S3, Backblaze B2 and custom S3 endpoints are supported. [Storage setup and transfer details](docs/STORAGE.md)
- **Know what leaves the machine.** Generating or exporting a model request can upload references. Enabled cloud backups can transfer media on save. Only register trusted tools. Python scripts run locally and HTTP evaluators can receive media.

## Development

Run `npm run dev` for a foreground server, `npm run check` for syntax checks and `npm test` for the test suite. Stop the background server before starting a foreground instance. Provider tests use mocks.

- [Agent API and CLI](docs/AGENT_API.md) — inspect projects and preview prompt batches before creating them.
- [Checklist evaluators](docs/CHECKLIST_EVALUATORS.md) — add a Python script or HTTP service.
- [Storage adapters](docs/STORAGE.md#add-an-adapter) — register a new destination and test recovery.
- [Studio design system](docs/STUDIO_DESIGN_SYSTEM.md) — follow the interface conventions.

## License

The planned source license is MIT. The DAMAGE name, logo, demo media and soundtrack are separate from the source license.
