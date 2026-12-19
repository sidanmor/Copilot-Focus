# Walkthrough recording notes

These are captioned browser recordings, not live Copilot Desktop captures.
They use this repository's actual HTML, CSS and JavaScript renderers with
synthetic local data and mocked desktop/model handlers. The Next prompts
walkthrough also uses the `provider/suggestions.mjs` controller.
An illustrative shell supplies the title, step captions
and, for Next prompts and Read aloud, a sample chat beside the canvas.
Right-side placement is illustrative; the app controls real placement.

| Video | Workflow |
| --- | --- |
| [Focus](videos/focus-walkthrough.mp4) | Purpose, optional calendar window, estimated reading/response time, attention/priority/context-switch signals, and included sessions/soft ranking guidance in Focus Settings. |
| [Next prompt suggestions](videos/next-prompts-walkthrough.mp4) | Completed-answer cards beside a chat, Copy, Edit and Cancel, More ideas, and Regenerate. |
| [Read aloud](videos/read-aloud-walkthrough.mp4) | Open the canvas, play and stop, follow the moving word highlight, skip ten seconds, and start from a selected word. |

Focus and Next prompts are H.264 MP4, 1600 x 1000, 25 fps: Focus is 39.20 seconds
and Next prompts is 37.40 seconds. Both have burned-in English step captions,
web-optimized metadata and **en-US-AndrewMultilingualNeural** narration. The
Next prompts walkthrough is unchanged; Focus was re-recorded from the current
renderer. Watch fullscreen for small control
labels. Browser zoom improves legibility without changing renderer source.
The preview PNGs remain frames from these visual tracks.

Read aloud is a 26-second H.264 MP4, 1440 x 810, with English step captions.
Its sound is the canvas's local Microsoft David Desktop voice reading the
sample response, not a separate narration. The recording steps through the
local audio timeline to align the word highlight with playback.

## Rebuild the narration

To reproduce the purpose-led Focus visuals, use the optional
[recording script](../scripts/record-focus-purpose.py) and its
[isolated fixture](../scripts/focus-video-fixture.mjs). The script requires the
already-installed Python Playwright, Microsoft Edge and `imageio-ffmpeg`.
It shows the actual top-level Focus Settings and types a synthetic guidance draft
without saving it. It does not open the separate Suggestion settings.

```powershell
python scripts\record-focus-purpose.py --work-dir C:\Temp\focus-purpose
python scripts\narrate-walkthroughs.py --video focus --source-video C:\Temp\focus-purpose\focus-purpose-silent.mp4 --work-dir C:\Temp\focus-purpose\narration
```

The result explains a recommendation, not automatic scheduling. Calendar access
is optional; time is bounded by the next busy event or working-hours end.
Reading uses the implementation's 220-word/minute baseline, not a measurement
of the user's speed. Estimated response/action time and context switching are
separate inputs. Focus Settings supplies exclusions and soft ranking guidance,
not arbitrary algorithm programming or permission to approve requests.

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
In the Next prompts video, clipboard actions use synthetic prompts and edit is
demonstrated without submitting. Focus demonstrates only reading and a settings
draft; no saved setting changes. No live session is opened, messaged,
approved or reconfigured, and no installed extension is reloaded.
There are no credentials or temporary token-bearing URLs in these deliverables.
Model wording, timings and the app shell in real use will differ.

The approach follows the upstream
[next-prompt-suggestions recording guide](https://github.com/sidanmor/copilot-next-prompt-suggestions/blob/main/docs/demo.md):
Playwright with installed Microsoft Edge captures real renderer interactions;
FFmpeg encodes the recording and adds narration. The existing `npm run preview:test` fixture is
available for safe interactive Focus checks. Recording-only scaffolding is not
part of the shipped plugin.
