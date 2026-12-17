<p align="center">
  <img src="public/damage-logo.svg" width="86" height="86" alt="">
</p>

# DAMAGE

**Turn a good take into a workflow you can reuse.**

DAMAGE is a local studio for making and comparing AI-generated video. Change one part of a shot, review the results against the same criteria, and carry what works into the next shot.

Say you’ve spent an afternoon getting a character’s look and movement right. Now you want to try a different camera move. Save the character description and portrait together as an **element**, keep the shot directions in a **template**, and make the camera move a **variable**. You can try several versions without rebuilding the shot or losing the one you liked.

Each take keeps the prompt sent to the model, its references, settings and seed when available. That history lets you trace a result back to the choices behind it, compare how often a change works and pick up where you left off.

[Watch the walkthrough](https://www.youtube.com/watch?v=VGqYrZFabc8) · [Try a controlled comparison](#try-a-controlled-comparison) · [Prompting guide](docs/PROMPTING.md) · [Agent API](docs/AGENT_API.md)

## Quick start

Use **Node.js 22.14 or newer** with npm. DAMAGE has no runtime packages to install.

```sh
git clone https://github.com/throbbing-pixel/damage.git
cd damage
npm start
```

Open [http://127.0.0.1:4180](http://127.0.0.1:4180). The server runs in the background on that fixed address. Use `npm run status` to check it, `npm restart` to reload it or `npm stop` to shut it down.

## Try a controlled comparison

Should the camera follow a tiny robot or let it walk across the frame? Use one template to plan both shots. You can preview exactly what would change without an API key or credits.

1. Create a project called **Desk robot**. Click **+** beside **Prompts** and name the first prompt **Static**.
2. In **Prompt Composer**, add a section and paste this prompt.

   ```text
   A tiny red toy robot walks from left to right across a wooden desk.
   {camera_move}
   Keep the whole robot in frame in one continuous shot.
   ```

3. When **Create variable** opens, enter `The camera stays still.` as the **Current value** and click **Apply variable**.
4. Choose **Templates → Save current prompt as template**. Name it **Robot walk** and save. From that version, create a second prompt named **Tracking** and enter `The camera tracks right alongside the robot.` for `{camera_move}`.
5. Open **Generate video**, select **Run all prompts**, then choose **Runway → Seedance 2.5**, four seconds and 480p. Expand **Preview prompt**. Check that only the middle line changes. The robot, action and framing instructions should match.
6. Click **Cancel**. Previewing is free. Confirming generation with a connected service submits paid requests.

## Review and compare takes

If you decide to generate the shots, keep the model, references and settings fixed. Where supported, choose **Advanced settings → Same seed for every take**. Repeat the comparison with a few different seeds to see whether the result holds up. A shared seed doesn’t guarantee identical output.

In **Generations → Checklist**, score each question separately.

- Did the robot walk to the right?
- Did the camera stay still or track the robot as directed?
- Did the whole robot stay in frame?

The **Prompt Leaderboard** shows how often each version passed on the first take, within three takes or eventually. If the camera follows the robot but keeps cutting off its feet, you know which direction to revise. Keep the movement that worked and test a wider frame. [How the leaderboard scores takes](docs/PROMPTING.md#reading-the-leaderboard)

## Reuse what worked

Save the revised framing as a new template version and add a note explaining why. Preview the differences before applying it to other prompts. Earlier takes keep their original inputs, so you can always compare the two versions.

For the next shot, keep the robot and camera move. Replace `a wooden desk` with `{surface}` and try the same walk across `a piano keyboard` or `a kitchen counter`. The work you put into the first shot gives you a starting point for the rest of the sequence.

Use **Recording stops** to save a view, screenshot and finding. Export a Markdown log to share how you arrived at a shot. A [decision stop](docs/PROMPTING.md#documenting-a-decision) pauses new submissions and retries while existing requests continue.

## Connect a video service

Click **Setup** or **Configured** in the header to open **Connections**. Add a key for the service you want to use. You can also copy [`.env.example`](.env.example) to `.env`, fill in the relevant key and run `npm restart`.

| Service | Models available in DAMAGE | Key |
| --- | --- | --- |
| Runway | Seedance 2.5, Gen-4.5, Gen-4 Turbo, Kling 4.0 | `RUNWAYML_API_SECRET` |
| BytePlus ModelArk | Seedance 2.5, 2.0, 2.0 Fast, 1.5 Pro | `ARK_API_KEY` |
| Higgsfield | Seedance 2.5 | `HF_API_KEY` |

**Configured** means a key is present. Check account access and credit balance with your provider. [Model and reference options](docs/PROMPTING.md#model-and-reference-options)

## Plan your generation budget

Reusing a tested setup can save time and credits by avoiding repeat experiments. When two approaches both work, compare the cost of getting a usable take. The **Prompt Leaderboard** counts all attempts toward the cost per take that passed your selected checks.

Open **What’s the DAMAGE?** to set a budget, review estimates and check reported charges. **Generate video** previews the batch estimate, including potential retries. [How pricing, limits and reconciliation work](docs/PROMPTING.md#costs-and-retries)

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
