# Damage project instructions

Damage is the standalone video prompting app in this repository. Its GitHub remote is https://github.com/throbbing-pixel/damage.git. Smatter and Outbreak are separate projects; keep their files and Git history out of this repository.

- Damage's application port is fixed at 4180. Tests use OS-assigned temporary ports. Never stop another app to free the port.
- Keep existing media, project metadata and the local API key in place. Do not commit `.env`, runtime data, logs, screenshots, or other test artifacts. `.env.example` contains placeholders only.
- Before publishing code changes, run `npm run check` and `npm test`. Verify UI changes in the browser when possible. Do not submit paid BytePlus generations for a routine check.
- After completing a meaningful feature, verify, commit, and push completed changes automatically. Ask the user if publishing is questionable due to unresolved issues or uncertain scope. Do not offer a push-button follow-up; it does not render as a button for this user.
- When the user explicitly requests a push, complete it and report the branch and resulting commit. Do not replace the requested push with another approval button.
- For agent-driven prompt creation, read `docs/AGENT_API.md` and use the versioned local API or `scripts/agent.mjs`. Preview batches before applying, preserve the returned prompt IDs, and reuse batch keys on retries. Do not edit runtime project JSON or submit paid generations as part of prompt creation.

- For checklist evaluator setup or automated analysis, read `docs/CHECKLIST_EVALUATORS.md` and the review section of `docs/AGENT_API.md`. The built-in pitch evaluator plus user-registered Python/HTTP checklist tools are implemented; registration requires explicit trust. Read their protocol before adding tools. Preserve original scripts and take evidence; do not create template versions for checklist changes.
