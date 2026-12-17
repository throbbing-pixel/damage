<p align="center">
  <img src="public/damage-logo.svg" width="86" height="86" alt="">
</p>

# DAMAGE

**What worked? What changed? What did it cost?**

DAMAGE is a local studio for making and comparing AI-generated video. Write a prompt once, vary the parts you want to test, and review each take against the same checklist. Every new take keeps the text sent to the model, its references, settings and available seed.

The name comes from asking *“What’s the damage?”* If you generate eight takes and keep one, the cost of that shot includes all eight.

[Watch the walkthrough on YouTube](https://www.youtube.com/watch?v=VGqYrZFabc8) · [Try an example](#try-it-without-spending-credits) · [Storage and recovery](docs/STORAGE.md) · [Agent API](docs/AGENT_API.md)

## Quick start

Use **Node.js 22.14 or newer** with npm. DAMAGE has no runtime packages to install.

```sh
git clone https://github.com/throbbing-pixel/damage.git
cd damage
npm start
```

Open [http://127.0.0.1:4180](http://127.0.0.1:4180). The server runs in the background on that fixed address. Use `npm run status` to check it, `npm restart` to reload it or `npm stop` to shut it down.

## Try it without spending credits

Should the camera follow a tiny robot or let it walk across the frame? Use one template to plan both shots. You’ll preview the exact wording and estimated cost without an API key.

1. Create a project called **Desk robot**. Click **+** beside **Prompts** and name the first prompt **Static**.
2. In **Prompt Composer**, add a section and paste this prompt.

   ```text
   A tiny red toy robot walks from left to right across a wooden desk.
   {camera_move}
   Keep the whole robot in frame in one continuous shot.
   ```

3. When **Create variable** opens, enter `The camera stays still.` as the **Current value** and click **Apply variable**.
4. Choose **Templates → Save current prompt as template**. Name it **Robot walk** and save. From that version, create a second prompt named **Tracking** and enter `The camera tracks right alongside the robot.` for `{camera_move}`.
5. Open **Generate video**, select **Run all prompts**, then choose **Runway → Seedance 2.5**, four seconds and 480p. Expand **Preview prompt**. Only the middle line should change between the two prompts. Check the estimated total for both shots.
6. Click **Cancel**. Previewing is free. Confirming generation with a connected service submits paid requests.

Try the same exercise with a different variable. Light a diner with `{lighting}` set to `morning sunlight` or `pink neon`. Or fold a crane from `{material}` and compare `rice paper` with `gold foil`. [More on prompts, elements and seeds](docs/PROMPTING.md)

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

If you generate the robot shots later, use **Generations → Checklist** to score each take. Did the robot walk to the right? Did the camera move as directed? Did the whole robot stay in frame? Score each question separately so you can see which part of the shot needs work.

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

DAMAGE’s source code is licensed under the [MIT License](LICENSE). The DAMAGE name, logo, demo media and soundtrack are excluded from this license.
