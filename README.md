# Focus for Copilot

Three canvases in one plugin for the **GitHub Copilot desktop app**:

- **Focus** brings forward a session that needs you, with related sessions,
  conversation context and integrated next-prompt suggestions.
- **Next prompt suggestions** offers follow-up cards beside an individual chat.
  Copy one, edit it first, or explicitly send it to that conversation.
- **Read aloud** reads the latest response in the current chat, including earlier updates for the same request, with
  local voice selection, speed control, word highlighting and click-to-seek.

## Install

Requires Copilot Desktop with executable plugin/canvas extensions, a separately
installed and signed-in Copilot CLI on `PATH`, and Node.js 22+.
Keep an app-connected local chat runtime loaded for Focus monitoring; calendar
access is optional. No npm dependencies are needed.

```powershell
copilot plugin marketplace add sidanmor/Copilot-Focus
copilot plugin install focus@sidanmor-focus
```

Enable **focus** in the app's **Customize** plugin controls, when available.
Reload extensions in existing local sessions or restart Copilot Desktop.

**Upgrading from separate extensions?** Disable the old Focus and
next-prompt-suggestions copies/plugins first, without deleting their artifacts
or drafts. Use one installation source so duplicate engines do not run.

## Updates

Subscribe to **Watch → Custom → Releases** on this repository for announcements.
Focus and Next prompt suggestions show a dismissible notice when a newer stable
GitHub Release is available, with release notes and this command:

```powershell
copilot plugin update focus@sidanmor-focus
```

Reload extensions in existing sessions or restart Copilot Desktop afterward.
The background check is shared across local sessions and cached for 24 hours;
dismissing a version hides it in both views, but not future releases.
Nothing is installed automatically. Older installations must update once to
version 1.1.0 or later before they can show these notices.

## Use

1. Open **Focus** from **Canvases**. Follow its recommendation, browse with the
   priority arrows, or select a related session. Use **Settings** to choose
   which sessions participate. Click a status count (Review, Working, Waiting,
   Postponed, Idle or Unknown) to list its sessions and open their native chats.
2. Read the result and use its next-prompt cards. **Mark reviewed** acknowledges
   that result, not an approval; **Snooze 10m** postpones it.
   **Open chat** takes you to native replies and approvals.
3. In a chat, open **Next prompt suggestions** from **Canvases**, or run
   `/next-prompts open`. The panel can also open automatically after a completed answer.
   **Copy** never sends; **Edit** lets you revise before sending.
   **More ideas** adds cards (up to six); **Regenerate** replaces them.
4. Open **Read aloud** from **Canvases** to see the latest response in order, with Markdown formatting.
   Choose a local voice and a speed from the **Speed** dropdown, then press
   **Read aloud**. The moving word highlight follows speech; use the position
   slider or click a word to seek. On Windows, **-10 seconds** and **+10 seconds**
   jump through the generated audio.

Nothing sends or approves automatically. Native cards send only when you choose;
Focus's **Use prompt** fallback only fills a draft. Copilot Desktop controls panel
placement, including left/right. AI ranking and suggestion generation may consume
additional Copilot usage; bounded conversation context is sent to Copilot's model
service. Read aloud uses installed Windows voices for seekable audio, or
browser-provided local voices where seekable audio is unavailable. It does not
send answer text to a speech service.

All three canvases automatically follow the app's selected appearance, including
changes while open. The two suggestion/focus views also share their floating
settings windows. There is no separate canvas theme preference.

**Suggestion settings**, beside **Auto (this session)** in either canvas, are shared
across both views and reloads, separately from Focus's session-ranking Settings.
The floating settings window keeps drafts when dismissed with Escape or a click outside.
Choose soft topic preferences (none means balanced), optional guidance, and Auto
or an available account/runtime model for background suggestions only.
**Generate automatically** and **Open panel automatically** are independent saved
defaults; **Auto (this session)** overrides generation until the provider reloads,
with **Use saved default** in Suggestion settings to remove that override.
**Save** keeps cards and applies to future generation; **Save & regenerate**
refreshes them without sending. Guidance never grants access or changes chat
instructions; do not enter secrets. Preferences are stored locally under
`COPILOT_HOME/extension-data/next-prompt-suggestions/settings.json` (default
`~/.copilot`). Model discovery failures show a retry option; Auto stays usable.

## Watch: two short walkthroughs

### Focus: choose and review a session

https://github.com/user-attachments/assets/0fb2d8a9-0e3d-4a48-b21c-23cd1a4645ca

[Download MP4 (39 sec)](docs/videos/focus-walkthrough.mp4)

### Next prompts: follow up beside a chat

https://github.com/user-attachments/assets/77eff767-0559-4b95-b6c8-8a6dfe0e596f

[Download MP4 (37 sec)](docs/videos/next-prompts-walkthrough.mp4)

Captioned recordings narrated with **en-US-AndrewMultilingualNeural**, using
the **real current canvas renderers** with
synthetic sessions, model results and safe mocked handlers. The chat shell and
right-side layout are illustrative, not live Desktop capture. No real prompts
were sent. [Recording details](docs/walkthroughs.md).

See the [technical reference](docs/reference.md) for alternative installation,
troubleshooting, privacy/storage details and development checks.
