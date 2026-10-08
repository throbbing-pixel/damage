# Damage project instructions

Damage is the standalone video prompting app in this repository. Its GitHub remote is https://github.com/secretfeature/Damage.git. Smatter and Outbreak are separate projects; keep their files and Git history out of this repository.

- Damage's application port is fixed at 4180. Tests use OS-assigned temporary ports. Never stop another app to free the port.
- Keep existing media, project metadata and the local API key in place. Do not commit `.env`, runtime data, logs, screenshots, or other test artifacts. `.env.example` contains placeholders only.
- Before publishing code changes, run `npm run check` and `npm test`. Verify UI changes in the browser when possible. Do not submit paid BytePlus generations for a routine check.
- After completing a meaningful feature, provide a clickable **Push to GitHub** action in the final response using a Codex follow-up list item. The action should request committing and pushing the completed Damage changes to this repository, with appropriate verification and without secrets or local media. This is the user's requested workflow: they should be able to click the action instead of typing "push". The action offers a push; it does not authorize an automatic push before the user clicks or otherwise asks.
- When the user explicitly requests a push, complete it and report the branch and resulting commit. Do not replace the requested push with another approval button.
