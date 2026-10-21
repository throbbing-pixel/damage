# Studio design system, version 1

DAMAGE implements Studio in `public/studio-tokens.css` (portable design decisions and the navigation arrow) and `public/studio.css` (DAMAGE layout and adapters for existing components). The current palette is graphite, warm white and apricot. The existing ninja-star logo is preserved.

## Shared visual language

| Role | Tokens / behavior |
| --- | --- |
| Frame and hierarchy | Canvas → panel → workspace → surface; use borders and spacing before shadows. |
| Reading | Primary text for content, secondary text for labels, subtle text for supplemental metadata. System sans font; monospace only where alignment or literal code helps. |
| Interaction | Apricot for the primary action, keyboard focus and selected item. Keep selection separate from success, warning and error. |
| Navigation | `studio-selection-arrow` plus `aria-current="true"` points into the workspace. The whole surface follows the right chevron, including its interior. Asset and take selections use a rectangular ring. |
| Controls | 32px default height, 44px on coarse pointers; visible keyboard focus; native buttons, inputs and selects retain their semantics. |
| Density | 4/8/12/16/24px spacing scale, 4/6/10px corners, 11–14px utility/reading text, 21px workspace title. |
| Motion | Short transitions governed by `--studio-motion`, zero under reduced-motion preference. |

Do not use accent color alone to explain status. Pair it with text, an icon, selected/pressed semantics, or a labeled control. Product-specific CSS must consume semantic tokens instead of introducing another color palette. The legacy stylesheet remains for component behavior; `studio.css` is the migration adapter, loaded last.

## DAMAGE interaction contract

- The project and prompt navigation remain on the left. Composer, Assets and Generations operate within the active prompt.
- A single reference dock lives below the working area. On desktop, the workspace scrolls independently and the dock remains accessible. Smaller screens use document scrolling to keep controls usable.
- Composer and Assets share **Prompt references**. Clicking a library item previews it; **Add to prompt** attaches it and opens the dock without navigating away from Assets. Dragging to empty dock space adds; dragging onto a slot replaces using the existing asset-only / asset-and-prompts workflow. Referenced text still highlights its corresponding card. Removing a reference retains library media and is blocked while its mention remains in the prompt.
- Dock **Collapse** and **Larger previews** are browser preferences, not properties of a prompt or generation. Switching tabs does not discard reference selection or the current draft.
- Generations shows **References used**, labeled with the selected take and **Read-only snapshot**. Its cards open the recorded take details; no rename, replacement or library editing controls appear there.
- The take list, player, review and dock follow one selection. Polling keeps the selected take while it remains visible. A filter that excludes it selects the first visible take, or the empty state. Take numbers are chronological within each prompt and do not change with review filters.
- Edit the project generation checklist from **Generations → Checklist…**, independently of template versions. Existing projects start from their latest saved checklist. New takes snapshot it; existing takes retain criteria and results, with a preview to add missing criteria. Binary criteria can use Pitch analysis with per-take Check pitch, optional automatic checks for new takes, and expandable reports/history. Automated outcomes feed summaries unless a manual rating overrides them. Pending comments flush when switching away. The executed prompt is available beneath playback, with older reconstructed text labeled explicitly.
- **Rerun** retains the original submission workflow and billing behavior. **Use in new prompt** creates a separate prompt with copied values, settings and pinned reference versions. Its copied text is unlinked from reusable elements so editing it cannot rewrite the source element. The original generation and its reviews stay intact.
- New arrivals and opening Generations never start playback by themselves. Clicking a take starts playback; leaving Generations pauses it.

## OUTBREAK adoption

OUTBREAK stays a separate repository and workflow. Start by copying/versioning the portable token stylesheet, then add its own small layout adapter. Do not import DAMAGE's `app.js`, APIs, prompt storage or generation model. If both products begin changing the tokens regularly, extract the portable layer into a versioned shared package; a cross-repository filesystem dependency is unnecessary now.

Map OUTBREAK's existing workflow onto these roles before changing layouts:

| Studio role | DAMAGE | OUTBREAK adaptation |
| --- | --- | --- |
| Navigation | Projects and prompts | Its existing scene/character hierarchy |
| Main working area | Prompt composer / take playback | Scene or animation viewport |
| Inspector | Selected asset / take review | Properties of the selected scene object or animation |
| Bottom contextual dock | Prompt refs / take snapshot | Inputs and clips relevant to the current selection |
| Primary action | Generate | The relevant scene/animation action, never an inherited DAMAGE label |

Carry the typography, spacing, controls, focus rules and selection shapes across. Decide dock contents from OUTBREAK's actual selection model. Editable current inputs and recorded output inputs must remain visibly distinct wherever both are present. Preserve OUTBREAK's own viewport, camera, timeline and keyboard interactions.

## Dialog panels

Every modal uses `dialog.studio-dialog` with three regions: `.dialog-panel-header`, `.dialog-panel-body`, and `.dialog-panel-footer`. The header and bottom actions remain visible; the body is the scroll container, bounded by the viewport height. Preserve each dialog's appropriate width. Put primary actions, cancel/done controls, and submission status or errors in the footer. Avoid adding a second height-limited scrollbar to lists within the body.

For a dialog containing one form, keep that form as the direct child with `.dialog-panel-form`, with all three regions inside it. Native `method="dialog"` confirmations keep their button values and normal close behavior. If a form is inside the body, associate its footer submit button explicitly using `form="the-form-id"`; use `type="button"` for unrelated actions. Existing labels, required validation, and event handler IDs must remain intact.

## Verification

Run `npm run check`, `npm test`, and `git diff --check`. Browser-check all three workspaces, read-only generation references, filtering and take selection, dock modes, library preview/add interactions, and narrow layouts. No paid generation is needed for these checks.

## Generation dialog scope

Generate video opens with the current prompt selected in a prompt picker. Run all prompts disables the picker, shows the exact active prompt count and warning, and forces one request per prompt. Generation settings apply to the selected scope; prompt text, values and references stay separate. Optional Re-run on error accepts 1-5 additional attempts. The fixed footer shows initial requests and maximum attempts including retries. Batch results open with All project takes enabled. Automatic retries are server-managed and apply only to confirmed generation failures, never pitch/review failures or uncertain submissions.
