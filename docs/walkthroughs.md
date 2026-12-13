# Walkthrough recording notes

These are narrated, captioned browser recordings, not live Copilot Desktop captures.
Both use this repository's actual HTML, CSS and JavaScript renderers and
`provider/suggestions.mjs` controller, with synthetic local data and mocked
desktop/model handlers. An illustrative shell supplies the title, step captions
and, in the second video, a representative chat beside the actual suggestions
canvas. Right-side placement is illustrative; the app controls real placement.

| Video | Workflow |
| --- | --- |
| [Focus](videos/focus-walkthrough.mp4) | Recommendation, priority browsing, related-session selection, integrated Copy, conversation reading and Mark reviewed. |
| [Next prompt suggestions](videos/next-prompts-walkthrough.mp4) | Completed-answer cards beside a chat, Copy, Edit and Cancel, More ideas, and Regenerate. |

The files are H.264 MP4, 1600 x 1000, 25 fps: Focus is 36.32 seconds and Next
prompts is 37.40 seconds. Both have burned-in English step captions,
web-optimized metadata and **en-US-AndrewMultilingualNeural** narration. The
original encoded video tracks are unchanged. Watch fullscreen for small control
labels. Browser zoom improves legibility without changing renderer source.
The preview PNGs remain frames from these visual tracks.

## Rebuild the narration

[The timed narration transcript](videos/narration.json) defines the exact voice,
speech rate and cue starts, aligned to the existing on-screen steps.
The [Focus captions](videos/focus-walkthrough.en.vtt) and
[Next prompts captions](videos/next-prompts-walkthrough.en.vtt) contain the spoken
transcripts, timed from the speech service's word boundaries. They complement
the unchanged burned-in step captions.

The optional [narration builder](../scripts/narrate-walkthroughs.py) uses Python
with `edge-tts` and `imageio-ffmpeg`; these are media-build tools, not plugin
dependencies. From the repository root, with those tools installed:

```powershell
python scripts\narrate-walkthroughs.py --work-dir C:\Temp\focus-narration
```

The work directory must be outside the repository. The builder reads the current
MP4 video tracks and writes narrated MP4s, VTT captions, individual speech clips,
and timing reports there. It rejects a missing Andrew voice or a cue that would
overrun its step; it never substitutes a voice, truncates speech or stretches
the visuals. After validation, copy the two MP4s and VTTs into `docs/videos`.
Rerunning on the narrated videos replaces their audio rather than layering it.

Only the public instructional transcript is sent to Microsoft's online speech
service through `edge-tts`. Speech uses the exact voice above at `+4%` rate.
Two-pass normalization targets -16 LUFS and -1.5 dBTP; AAC audio is mono at
48 kHz, with silence between steps and after the final sentence.
The builder checks decoding and verifies the encoded video stream is identical.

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
FFmpeg encodes the recording and adds narration. The existing `npm run preview:test` fixture is
available for safe interactive Focus checks. Recording-only scaffolding is not
part of the shipped plugin.
