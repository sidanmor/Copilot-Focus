# Focus for Copilot

Two canvases in one plugin for the **GitHub Copilot desktop app**:

- **Focus** brings forward a session that needs you, with related sessions,
  conversation context and integrated next-prompt suggestions.
- **Next prompt suggestions** offers follow-up cards beside an individual chat.
  Copy one, edit it first, or explicitly send it to that conversation.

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

## Use

1. Open **Focus** from **Canvases**. Follow its recommendation, browse with the
   priority arrows, or select a related session. Use **Settings** to choose
   which sessions participate.
2. Read the result and use its next-prompt cards. **Mark reviewed** acknowledges
   that result, not an approval; **Snooze 10m** postpones it.
   **Open chat** takes you to native replies and approvals.
3. In a chat, open **Next prompt suggestions** from **Canvases**, or run
   `/next-prompts open`. The panel can also open automatically after a completed answer.
   **Copy** never sends; **Edit** lets you revise before sending.
   **More ideas** adds cards (up to six); **Regenerate** replaces them.

Nothing sends or approves automatically. Native cards send only when you choose;
Focus's **Use prompt** fallback only fills a draft. Copilot Desktop controls panel
placement, including left/right. AI ranking and suggestion generation may consume
additional Copilot usage; bounded conversation context is sent to Copilot's model
service.

## Watch: two short walkthroughs

| Focus: choose and review a session | Next prompts: follow up beside a chat |
| --- | --- |
| [![Focus walkthrough preview](docs/images/focus-walkthrough.png)](docs/videos/focus-walkthrough.mp4) | [![Next prompt suggestions walkthrough preview](docs/images/next-prompts-walkthrough.png)](docs/videos/next-prompts-walkthrough.mp4) |
| [Watch / download MP4 (36 sec)](docs/videos/focus-walkthrough.mp4) | [Watch / download MP4 (37 sec)](docs/videos/next-prompts-walkthrough.mp4) |

Captioned, silent recordings of the **real current canvas renderers**, using
synthetic sessions, model results and safe mocked handlers. The chat shell and
right-side layout are illustrative, not live Desktop capture. No real prompts
were sent. [Recording details](docs/walkthroughs.md).

See the [technical reference](docs/reference.md) for alternative installation,
troubleshooting, privacy/storage details and development checks.
