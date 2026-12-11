# Walkthrough recording notes

These are silent, captioned browser recordings, not live Copilot Desktop captures.
Both use this repository's actual HTML, CSS and JavaScript renderers and
`provider/suggestions.mjs` controller, with synthetic local data and mocked
desktop/model handlers. An illustrative shell supplies the title, step captions
and, in the second video, a representative chat beside the actual suggestions
canvas. Right-side placement is illustrative; the app controls real placement.

| Video | Workflow |
| --- | --- |
| [Focus](videos/focus-walkthrough.mp4) | Recommendation, priority browsing, related-session selection, integrated Copy, conversation reading and Mark reviewed. |
| [Next prompt suggestions](videos/next-prompts-walkthrough.mp4) | Completed-answer cards beside a chat, Copy, Edit and Cancel, More ideas, and Regenerate. |

Both files are H.264 MP4, 1600 x 1000, 25 fps, approximately 37 seconds, with
burned-in English step captions and web-optimized metadata. Watch fullscreen for
small control labels. Browser zoom improves legibility without changing renderer
source. The linked PNGs in the README are frames from the corresponding videos.

## Safety and scope

The recording fixture imports no Copilot SDK, reads no user history, and makes no
model calls. It serves only loopback pages in an isolated browser context.
Clipboard actions use synthetic prompts; edit is demonstrated without submitting.
Mark reviewed changes fixture state only. No live session is opened, messaged,
approved or reconfigured, and no installed extension is reloaded.
There are no credentials or temporary token-bearing URLs in these deliverables.
Model wording, timings and the app shell in real use will differ.

The approach follows the upstream
[next-prompt-suggestions recording guide](https://github.com/sidanmor/copilot-next-prompt-suggestions/blob/main/docs/demo.md):
Playwright with installed Microsoft Edge captures real renderer interactions;
FFmpeg encodes the recording. The existing `npm run preview:test` fixture is
available for safe interactive Focus checks. Recording-only scaffolding is not
part of the shipped plugin.
