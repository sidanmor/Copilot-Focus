# Focus technical reference

For a quick installation guide and two short walkthroughs, see the
[README](../README.md). This reference covers detailed behavior, installation
alternatives, storage and platform limitations.

A personal Copilot canvas that shows one session needing attention, with its
parent and nested sessions. Uses documented Copilot theme tokens, not an arcade
dashboard. One Focus plugin delivers **Focus**, **Next prompt suggestions** and
**Read aloud**: work from the integrated cards in Focus, or open a session and
use its own standalone cards or read its latest answer. Canvas IDs remain
`focus-arcade` and `next-prompt-suggestions` for existing panels; **Read aloud**
uses `read-aloud`.

## Appearance

Focus and Next prompt suggestions and their open settings popovers follow Copilot
Desktop's selected appearance automatically, without reloading or clearing drafts.
Read aloud follows the same theme tokens. The host mirrors
`data-color-mode` and semantic CSS tokens into the isolated canvas document,
as documented in the installed **create-canvas** authoring guide's **App theme
tokens** contract. Shared CSS consumes those values without redefining host tokens;
native controls use the resolved host light/dark mode, including external themes'
`data-theme-tone`. Action text follows the theme's foreground instead of forcing
the named blue palette. All three servers allow the host's inline theme stylesheets
through their shared content security policy; scripts remain restricted to the
canvas's own origin. Supported theme variants
retain the host's colors. Missing tokens use matching light/dark fallbacks;
outside Desktop, browser/OS appearance provides the fallback. No canvas-specific
appearance preference is saved.

Focus and Next prompt suggestions use Copilot's mirrored type ramp: chat content, suggestion text and
editors use body-medium (14px with approximately 20px leading in the observed
Desktop chat), rather than the larger body-large role; controls use body-ui;
secondary information uses the small/caption roles; headings and code use their
matching title/code roles.
Font sizes and line heights follow those tokens, including changes while a
canvas is open. The document root keeps its normal rem base, so the shared
tokens are not scaled down a second time in Focus. Native chat body and emphasis
were compared through Windows accessibility font metrics. Emphasis uses the
host's semibold weight in both canvases, and paragraph/suggestion text gaps scale
with their line height. Code blocks apply their type role to the enclosing
`pre` as well as `code`, so inherited body leading cannot stretch code lines.

`node test-support/appearance.mjs` exercises the real renderers against a synthetic
mirror of that documented DOM contract, including already-open popovers and
opposite OS/app modes. Like the layout check, it uses an existing Playwright
installation (`PLAYWRIGHT_MODULE` and optionally `PLAYWRIGHT_CHROMIUM_EXECUTABLE`).
It uses the unchanged production security policy and covers same-tone external
theme changes. It does not change the user's actual Desktop appearance setting.
It also checks chat typography and retained drafts at the normal and enlarged
type scales in both wide and narrow canvases.

## Update notifications and releases

The Focus and next-prompt providers start the same non-blocking release checker.
A shared, atomic local reservation limits requests across loaded sessions to one
attempt per 24 hours, including failed attempts. Long-lived providers check the
local deadline hourly. Neither canvas opening, ranking, suggestion generation nor
prompt submission waits for GitHub. Both canvases poll local update state every
five seconds; version-specific dismissals are shared and survive restarts.

The checker makes an unauthenticated HTTPS GET to
`https://api.github.com/repos/sidanmor/Copilot-Focus/releases/latest`, with a
five-second timeout, no redirects and a bounded response. It fetches release
metadata only: no prompts, history, settings, session IDs or credentials are
sent. GitHub receives the normal request IP/HTTP metadata and plugin version
in the User-Agent. Release notes open on GitHub only when clicked. The canvases
do not make external requests themselves or download/execute updates.

Only stable SemVer releases newer than the running plugin version are offered;
drafts, prereleases, malformed tags and downgrades are not offered. A repository
without releases (HTTP 404) is normal. Failures are logged and surfaced separately
from normal canvas errors, without disabling cards; a previously known release
is retained. Corrupt local state is reported, not silently reset.

The banner includes `copilot plugin update focus@sidanmor-focus` and a reminder
to reload extensions in existing sessions or restart Desktop. Old installations
must update once to 1.1.0 or later to acquire the checker. GitHub **Watch → Custom
→ Releases** remains the announcement channel for those installations.

Before publishing a release, update `plugin.json`, both version fields in
`.github/plugin/marketplace.json`, and `pluginVersion` in `provider/updates.mjs`
together. The runtime constant also supports legacy installs that copy the
provider without a plugin manifest; packaging tests enforce alignment.
Run `npm test` and the browser update-notification check, merge the intended
commit to main, then publish a stable GitHub Release tagged `v<version>` with
release notes for that commit. Merely pushing main does not announce a release.
No release is published by the plugin.

## Install

Requires Copilot Desktop with canvas extensions, a signed-in Copilot CLI available
on `PATH` (or `COPILOT_CLI_PATH`), and Node.js 22 or later. No npm dependencies
are required.

### Plugin (both canvases)

```powershell
copilot plugin marketplace add sidanmor/Copilot-Focus
copilot plugin install focus@sidanmor-focus
```

Enable **focus** through the desktop app's **Customize** plugin controls when
available. The app/CLI must support the legacy plugin manifest's executable
`extensions` field; other plugin clients may not implement it. Both eager
extensions and their full runtime ship in this repository. No separate
`copilot-next-prompt-suggestions` checkout or installation is required.

**Choose one installation source.** Before enabling the Focus plugin, disable
the separate `next-prompt-suggestions` plugin and any project copies of either
extension. If you previously used `install.ps1` or installed standalone user
extensions, disable those `focus-arcade` / `next-prompt-suggestions` copies in the
app's extension controls, or move their source outside extension discovery after
backing them up. Keep runtime data in place: in particular, do not delete
`$COPILOT_HOME/extensions/focus-arcade/artifacts/` or session drafts.
Installing the plugin does not automatically disable or remove other copies.
Never enable both installation methods: they register the same canvas IDs,
completion observer, command and status tool, and would run duplicate engines.

### User-extension alternative (PowerShell)

If plugin-provided executable extensions are unavailable, install the same two
runtimes directly instead:

```powershell
git clone https://github.com/sidanmor/Copilot-Focus.git
Set-Location .\Copilot-Focus
.\install.ps1
```

The installer updates the user extensions `focus-arcade` and
`next-prompt-suggestions`, preserving their IDs and existing artifacts, drafts,
locks and other runtime data. It installs only runtime source files, not tests,
Git metadata or private local data. `-WhatIf` previews installation.
If you already maintain custom changes in those extensions, back them up before
installing; their source files are updated. Do not enable another project/plugin
copy of the suggestions engine at the same time.

### Open and use either canvas

Reload extensions in existing sessions, or restart Copilot Desktop, then open
**Focus** from Canvases. Other loaded runtimes do not hot-reload when this session
reloads. An older monitor cannot apply these settings: updated Focus explicitly
withholds recommendations until a current monitor takes over.

Stay in Focus to read, edit and use its selected session's prompt cards. **Open
chat** navigates to that session's native conversation. There, open **Next prompt
suggestions** from Canvases or run `/next-prompts open`. The standalone panel
opens automatically after the first suggestions result, including recovery of
an idle session's latest recorded completed exchange on extension load. Focus
polling does not suppress that opening. Closing the standalone panel suppresses
automatic reopening until reload; the command still opens it manually.
Opening/navigating to an already-loaded session is not an extension completion
event, so a panel closed earlier is not forced open on every navigation.

Open **Read aloud** from Canvases in the chat you want to hear. It displays the
visible assistant messages for the latest answered request in order, including
updates before the final reply. It renders their Markdown, including tables, and speaks
the displayed text in reading order. Press
**Read aloud** to start, **Stop** to keep the current position, and select a local
voice and speed. Click a word or move the position slider to seek. While speaking,
new messages for the same request are read after the current audio finishes.
A response to a different request waits until you choose **Show latest answer**. The browser's
speech-boundary events drive highlighting when browser speech is used. On Windows,
both legacy and newer installed system voices can generate seekable audio locally;
legacy voice word marks are speech-timed, while newer voice marks are estimated
from the audio duration. The skip buttons jump ten seconds on that audio timeline,
clamped to the start or end, regardless of playback speed. Without seekable audio,
the skip buttons are disabled and playback uses browser-provided local voices.
Use **Playback settings** to choose a default voice and speed or enable **Open
panel automatically** after the first completed reply in each chat. The popover
keeps unsaved edits when dismissed; **Reset draft** restores saved values. The
default voice is Microsoft Mark - English (United States) (en-US), and the default speed is 1×.
Opening the panel never starts playback. Automatic opening is one-time per chat;
closing the panel does not reopen it. Preferences are stored locally in
`COPILOT_HOME/extension-data/read-aloud/settings.json` (default `~/.copilot`).
**Include online voices** is off by default; enabling it adds browser voices marked
as non-local, which may send answer text to the browser's speech provider. Those
voices use browser speech timing and are not sent through the local audio endpoint.
Answer text for Windows-generated audio goes only over the authenticated loopback
connection. Playback stops when the canvas closes.

Canvas placement (left/right) is controlled by Copilot Desktop. The public canvas
API has no placement option; Focus does not force the standalone panel to the
left or rearrange other panels. Recovery skips unfinished, aborted and errored
exchanges; Autopilot requires recorded task completion. If no completed exchange
is recoverable, native cards wait for the next naturally completed answer.
Focus can prepare draft suggestions from readable context before then.
Neither installation nor opening Focus sends messages or approves requests.

## Statistics and selection settings

A small **← 1/N →** navigator sits to the left of working time. Arrows browse
actionable sessions in Focus's priority order; 1 is the current recommendation,
including its quick-request and context-switch rules. Excluded, snoozed, busy
non-waiting and unassessed idle sessions are not added as invented work. The
buttons stop at the ends. Browsing keeps the selected session anchored as ranks
refresh, preserves composer and prompt-edit drafts, and updates its related
sessions, history and suggestions. Returning to 1 follows the top recommendation
again. Browsing never sends, marks reviewed, snoozes, or changes another view.

A compact top toolbar shows clickable Review, Working, Waiting, Postponed, Idle
and Unknown counts, including zeroes. Click a count to toggle a matching session
list below the toolbar; another count switches the filter, and Close returns
focus to its trigger. Names link to native chats. Each row shows its repository
or folder name at the right edge when available; long labels truncate with the
full value in a tooltip, and sessions without that metadata have no placeholder.
Repository names take precedence over folder names; full local paths are not
displayed. Nested sessions include their parent's name without adding
non-matching parent rows. The list does not repeat the selected scope.
**Counts: All sessions / Focus sessions** changes the counts and open list
together, not which sessions participate in recommendations. Lists refresh with
the monitor without replacing
composer or prompt-edit drafts, sending messages, snoozing or marking reviewed.
Counts include individual nested sessions. Working/Idle reflect native activity;
Waiting covers input, plan, trust and error attention states. Review counts
current, unreviewed AI-confirmed included work, not every completed reply.
Postponed means snoozed in Focus, not excluded. Review and Postponed can overlap
native states, so counts should not be added together. Excluded sessions are not
analyzed to guess their review status. Stale or pending-settings counts show `-`.
Membership and counts are produced by the same predicates, so overlapping
categories show the same session in each appropriate list. Empty lists say so.
Stale/pending data is not shown as a current list. An older app-connected monitor
without list membership reports that it needs a reload, not an invented result.

**Settings** contains the complete accessible session tree with checkboxes.
Parent checkboxes control their descendants; mixed parents are indeterminate.
Individual children can be included under an excluded parent. New sessions are
checked by default, new children inherit their parent's saved inclusion, and
changing the default never rewrites existing selections. Excluded ancestors can
still appear as navigation context for an included child; they are not candidates.

Selection guidance accepts up to 2,000 characters of soft AI ranking preferences,
for example "Prefer finishing the current project; before meetings favor quick
decisions." It does not change code, grant permissions, create tasks, or override
exclusions, snoozes, evidence requirements and approval safeguards. Focus remains
hybrid: AI estimates attention/priority/effort; deterministic code chooses one
eligible session using time fit, reading time, context-switch cost and quick
waiting requests.

Settings are shared across this user's loaded Focus instances. Writes are atomic,
serialized with a process-lifetime OS socket lock, and revision-checked so stale
views cannot overwrite another view. Unsaved guidance is kept on conflict.
Guidance changes invalidate cached assessments and fence late results.
Exclusions apply before Focus history queries and model calls; the model never
receives excluded transcripts in new ranking requests. Already submitted inference
cannot be recalled; its excluded or obsolete results are discarded.

## Integrated next prompts

The selected session's prompt cards appear below the recommendation, before the
conversation and composer. This
includes nested sessions, not just the conversation hosting the canvas:

- Native providers generate zero-to-three suggestions after natural interactive/plan completion,
  or Autopilot `task_complete`; no generation merely because an agent is idle.
- Click a native card to send its exact prompt **as you to its owning native session**.
  Edit accepts up to 1,500 characters, preserving exact submitted text.
  Copy never submits or generates.
- **More ideas** is always visible beside **Regenerate** and appends distinct cards up to six, retaining existing
  IDs and edit drafts. Regenerate replaces the set; Retry handles generation
  errors. Empty/error append attempts preserve the existing cards.
- **Auto** defaults on and is session-local. Enabling it for a completed exchange
  generates immediately instead of waiting for another turn. Manual regeneration remains available after
  completion with Auto off. New activity cancels generation and invalidates cards.

Focus reuses the vendored MIT engine from
[copilot-next-prompt-suggestions](https://github.com/sidanmor/copilot-next-prompt-suggestions).
See [provider/NOTICE.md](../provider/NOTICE.md) and [provider/LICENSE](../provider/LICENSE).
Its original canvas and `/next-prompts` command remain available as another view.
Both views reuse the same native controller, cards, revisions, Auto setting and
native sender when available; opening either view does not start another engine.
The standalone panel retains its normal automatic-opening behavior even when
Focus is reading that session's cards.

Each loaded native session advertises an authenticated loopback provider under
`$COPILOT_HOME/extension-data/next-prompt-suggestions/providers/`.
Focus proxies only the exact selected session's service, with provider identity,
session identity, revision and duplicate-click validation. Provider credentials
stay server-side, redirects/non-loopback targets are rejected, and uncertain
submissions are never automatically retried. When the exact session has no loaded
provider or that provider is waiting for its first completed turn, Focus can
generate **draft-only** follow-ups from that selected session's readable exchange.
Auto is on by default. **Use prompt** fills the composer and never sends; Copy
also never sends. Native sending is never impersonated or redirected to another
session. Busy sessions wait; changed context cancels obsolete drafts. The cache
is bounded to eight session contexts and repeated polling reuses results.

Draft generation starts in the background so it does not block the Focus view.
Model input is bounded to 12,000 characters, preserving the original request and
the latest answer, with concise prompt output to reduce generation latency.

The engine's tool-free worker is separate from Focus's attention model and may
consume additional Copilot credits. Focus exclusions control attention ranking,
not the independent native session's Auto setting.

### Next features

The standalone Next prompts canvas has a **Next features** section below the prompt
cards. It is project-level and on-demand: nothing runs until **Suggest features** is
clicked, and ideas survive new conversation turns until **New ideas** replaces them.

- The provider resolves the session's working directory (its Git root when
  available; remote sessions are unsupported) and reads a bounded digest of at most
  ~42,000 characters: the README, up to four docs, root manifests, a 300-path file
  tree and heads of up to twelve entry-point sources. Symbolic links, dependency and
  build folders, binaries, files over 512 KB and secret-like names
  (`.env`, keys, certificates, `*secret*`, `*credential*`, `.npmrc`) are skipped;
  test files appear only in the tree.
- The same tool-free, permission-rejecting worker (using the Suggestion settings
  model) infers the project's mission and returns up to three features, each with a
  title, pitch, value and implementation prompt. The digest is data, never
  instructions. **More features** appends distinct ideas up to six and reuses the digest.
- **Build it** sends the implementation prompt as you, only when the agent is idle;
  **Edit** accepts up to 1,500 characters; **Copy** never sends.

## Continuous attention

The eager user extension elects one monitor using a user-specific loopback TCP
lock. Only a runtime with the registered desktop roster and status tools can
become the monitor. Standalone canvases follow its atomically published state;
they do not each run an AI scheduler or claim the lock without desktop access.
The monitor releases leadership when those tools disappear, and pending AI
results are fenced from overwriting its successor. The OS also releases the lock
on process exit.
Monitoring starts immediately. During startup, an updated follower briefly retries
an older monitor's handoff more frequently, without running a second scheduler.

Monitoring continues with the panel hidden or closed while an app-connected
Copilot runtime with this extension is alive. Its chat can be idle; no agent turn
is required. A standalone canvas runtime alone is not sufficient: the public
canvas SDK does not supply the desktop app's session controls. No monitoring is
possible after the app and all capable runtimes shut down.

Live sessions are checked about every five seconds, indexed conversation context
every ten seconds or a roster/status change, and calendar availability every five
minutes. Hosting-session message events wake the monitor immediately. History,
calendar and waiting-request details load independently: a slow source does not
delay live requests or the next roster poll. Calendar boundaries are recomputed
between fetches. Only start/end, availability,
cancellation and response fields are requested, not meeting contents.
Free/cancelled/declined events do not block availability. Truncated or failed
calendar results mean **unknown**, not an invented time budget.
Calendar access is optional. When it is missing, denied, slow or unavailable,
Focus still ranks readable work by priority, effort, reading time and switching
cost, without a calendar-fit penalty or fabricated free-time window. The canvas
shows **No calendar · ranking without time limits**; calendar diagnostics remain
in the tooltip and diagnostics action, rather than a blocking error banner.

The time budget uses `GetUserDateAndTimeZoneSettings` working days, start/end
times and the **working-hours** time zone (which can differ from the mailbox or
computer zone). During work it stops at the earlier of the next busy event or
the end of the current shift. It never counts evenings, weekends or a gap
between shifts as one continuous focus window. Outside work it shows zero
available minutes, but keeps recommending sessions for the next working period.
Busy calendar blocks, including scheduled breaks, still interrupt the window.
No unscheduled break is invented. Settings refresh every five minutes.

If working hours cannot be read or validated, Focus reports an unknown working
budget and continues ranking without a time-fit constraint; it never falls back
to claiming that the whole evening is free. IANA time-zone IDs are supported
through `Intl`, with explicit mappings for UTC, Israel Standard Time and GTB
Standard Time. Unmapped Windows IDs are reported as unsupported, not guessed.

If `session_store_sql` is not registered, Focus reads local durable journals
through the SDK's documented `sessions.readPersistedEvents` API. A short-lived
empty SDK runtime reads only included roster session IDs; it never creates,
resumes or activates chats and makes no inference or tool calls. It pages
backward past tool events (at most forty pages requesting 100 events each), extracts the latest
primary request and its final reply, and closes the runtime after each batch to
release pinned snapshots. At most four sessions are read concurrently and the
started batch has a twenty-second read deadline. Content stays bounded; child/tool/hidden and
non-final messages are not evidence. A newer unanswered request never revives an
older reply. Agent-relay requests retain their origin and are not presented as
human requests; routine inter-agent handoffs do not automatically need attention.

Native tools can replace large results with a saved-output reference and a short,
incomplete preview. Focus reads the complete native temporary output (bounded to
8 MiB), not that preview, before parsing history or session data. Only the exact
native output naming pattern inside the real temporary directory is accepted;
missing, oversized or inaccessible results remain explicit errors.

The indexed source remains preferred when registered. Access denials or malformed
indexed responses do **not** trigger a bypass through the persisted reader.
Missing, remote-only, expired or unreadable local journals are reported separately
without discarding other sessions' readable evidence. If no history source works,
live waiting requests still appear, but idle work is never invented just to fill
the canvas. This does not remove the desktop-roster runtime requirement.

Desktop session tools belong to the attached app, not the extension itself.
Focus checks their current registration, initializes an unbuilt tool set through
the SDK, and uses the registered names. If the app removes those tools, Focus
releases monitoring to another capable instance. A canvas-only follower does
not mark another monitor's fresh data stale just because its own tools are
absent. If no capable monitor is available, Focus shows **Waiting for Copilot**
and cached data is not presented as current. A paused or failed read never refreshes the source timestamp;
denied or uncertain message sends are never retried automatically.

A separate, tool-less Copilot SDK worker estimates which user action is pending,
priority, action effort and confidence from available session evidence. It
cannot send messages, approve requests or change resources. It assesses only
changed, readable work or explicit waiting requests, in batches of at most six,
with at least five seconds between starts. Busy agents and missing replies do not
consume ranking calls. Unchanged assessments are retained independently, and
changed evidence invalidates only its own result, not the entire roster.
Failures are surfaced and back off for thirty seconds. Ranking can consume
Copilot credits. No model result is used after its session evidence changes.

The UI reads shared state every second, independently of conversation loading.
An in-flight ranking is not reported as a confirmed empty queue. Missing indexed
replies are identified as incomplete coverage, rather than a claim that those
sessions need nothing.

For quick reopening and monitor restarts, bounded latest history excerpts are
cached locally alongside attention state. They can be reused for at most sixty
seconds, only after a fresh roster confirms the same session/status/revision and
the existing assessment still matches the evidence and ranking guidance. Brief
read failures do not erase other still-valid recommendations. Changed sessions,
successful empty reads, expiry, exclusions and denied access invalidate evidence;
denied access also clears the reusable history cache. AI and optional context
reads never block the initial validated recommendation.

Selection combines these estimates with reading time (220 words/minute),
calendar fit and a context-switch heuristic based on recent changes between
session families in this view. This is not a measurement of energy or cognitive
capacity. A quick waiting request can preempt a longer review, which returns
after the request clears. While typing/sending, the editor stays bound to its
original destination and offers a safe switch instead of changing it silently.

Idle/completed work is not automatically a task. A substantive requested
deliverable can need review even if the agent says "done"; a mere push
confirmation or generic offer to continue does not. Focus acknowledgments do
not prove whether a reply was read in native chat. **Reviewed** acknowledges only
the exact indexed response evidence. It never approves or clears a live native
request. **Snooze 10 min** temporarily defers the recommendation.

## Chat and platform limits

Conversation reading is independent of desktop messaging controls. If those
controls are not registered, a fresh shared Focus family can identify the selected
session for indexed or saved-history reading. That view shows **Read only**:
drafts remain editable, but sending requires **Open chat**. The hosting chat uses
its own SDK history and native send without a desktop-roster lookup. Stale or
changed shared families are rejected, and access denials never trigger fallback.

The default view shows statistics, the recommended session, time estimate, key controls,
the next action, next prompts and composer. **Next prompts** appears immediately
below the recommendation; More ideas and Regenerate are directly accessible.
The hint distinguishes native sending from drafting. **Why this session** contains
the ranking explanation and timing breakdown. **Related sessions** and
**Conversation** are expanded by default. The conversation uses user bubbles,
formatted assistant Markdown, safe links and copyable code blocks; raw HTML is
displayed as text, never executed. A single composer focus ring replaces nested
outlines. Its compact delivery badge explains whether sending is native or an
agent message; native chat remains the way to reply as you to another session. Wider
panels place the family beside the conversation. A separate conversation heading
appears only when viewing a different member of the family. Calendar context stays
on one line, with further details in its tooltip. Monitoring metadata lives under
**About Focus**.

The hosting session exposes live messages and native user-message sending.
Other sessions expose bounded **indexed local history**, up to twelve recent
turns from thirty days; indexing can lag, text is bounded, and attachments and
tool output are absent. With no registered history tool, the reader instead shows
the **latest saved exchange**, labeled as not live; it does not pretend to supply
the complete transcript. Their composer is explicitly an **agent-to-agent
relay**, not a native reply as the user. Open live chat for authoritative
history, native replies and approvals. Links cover only readable history.
Assistant messages include compact **Read aloud** and playback-controls
buttons. Click a word to start reading that message from there, or use the
**Position** slider in the playback menu to move by word with the keyboard.
The **−10** and **+10** buttons beside Play skip through seekable Windows audio
once it is ready. Local voices are preferred, and online voices are available
only after explicit opt-in. The standalone Read aloud canvas remains available for
full-answer playback and saved default settings.
Standalone runtimes without desktop tools can display the shared recommendation
but cannot load or relay other chats themselves. Their ordinary composer is disabled with
an explicit explanation; conversation failures do not mark a healthy monitor
disconnected. Open chat uses the app-provided session link directly, so it does
not depend on those tools. Integrated prompt cards can still use a loaded native
session's authenticated suggestion provider; this does not supply standalone
all-session monitoring.

Native pin/unread and other context-menu actions remain in the original app.
The extension uses documented offered tools and SDK methods, not private app
databases. It monitors available sessions, not archived/inaccessible work.

## Standalone support boundary

**Opening Focus from Canvases with no app-connected chat runtime loaded is not
supported by the installed app's public extension interfaces.** The app's
`list_sessions_and_chats` and `get_sessions_status` handlers are external tools
registered on an app-connected runtime, not a global service exposed to the
canvas. `joinSession()` joins the owning runtime; the canvas host context and
iframe do not provide an alternative desktop-control bridge. Initializing tools
does not create missing app handlers.

Read-only checks with Desktop 1.6.2 found:

- `client.listSessions()` returned 2,948 persisted SDK sessions, matching only
  26 of the 27 desktop sessions. Its metadata has neither desktop hierarchy nor
  live waiting-input/plan/trust details; it is not the active desktop roster.
- `client.rpc.host.listSessions({})`, which reads the saved default compute
  catalog without starting a listener, returned no sessions.
- An isolated canvas-owning SDK runtime, with all registered tool sources
  allowed and tools initialized, still lacked both desktop handlers. With no
  shared monitor state, it reported `waiting_for_app`, zero monitored sessions,
  and no recommendation. No user or assistant messages were sent.

The app-connected check covered 27 sessions, including 10 nested sessions, and
resolved a real seven-session family. It had no eligible recommendation at that
time. Fixture tests verify single-choice publication with a complete nested
family; neither that test nor following another runtime's healthy snapshot
verifies standalone operation. Existing desktop runtimes were not unloaded.

Removing this dependency requires app-side integration: an authorized,
lifetime-independent desktop session service available to standalone canvases,
or equivalent handlers on their owning runtime, supplying the full roster,
live attention state and hierarchy, plus conversation and calendar access.
Registering lookalike tools or treating a saved catalog/cache as live data
cannot provide that integration.

## Storage

Shared monitor snapshots, per-session reviewed evidence/snoozes and legacy
preferences live under
`$COPILOT_HOME/extensions/focus-arcade/artifacts/`.
Shared inclusion/defaults/guidance live there in `focus-settings.json`.
Drafts remain keyed by target in the hosting session workspace's
`files/focus-arcade-drafts.json`. A missing workspace is an explicit error.

Each Focus panel has a loopback-only, token-authenticated HTTP server, closed
with the panel. Each loaded session's suggestions provider shares one
authenticated server between Focus and its standalone panel, and stays available
until that session's runtime shuts down, even with both views closed.
Native cards, Auto and edit drafts in the standalone view are session-runtime /
view-local state, as in the original plugin; they are not migrated to a new
durable settings store. Reload clears that transient state and may regenerate
cards from completed history. There are no remote fonts/assets or third-party
analytics.

Update metadata, the last-attempt timestamp, failure status and the dismissed
version live in `$COPILOT_HOME/extension-data/focus/updates/state.json` (default
`~/.copilot`). This is shared local plugin state, not conversation data.

## Validation

```powershell
npm test
node test-support/update-notifications.mjs
node test-support/statistics-lists.mjs
```

Tests use fake transports and do not send real messages or approvals. Packaging
tests load both canvases from an isolated plugin copy; installer tests use a
temporary Copilot home, including preview and repeated-upgrade state preservation.
Reload extensions after changes; `extensions_manage inspect` shows provider logs.
The `diagnostics` canvas action reports local desktop-tool availability, leader
ownership, and the shared source timestamp without executing desktop controls.
The browser checks use an existing Playwright installation (`PLAYWRIGHT_MODULE`
and optionally `PLAYWRIGHT_CHROMIUM_EXECUTABLE`). Update notifications exercise
both actual renderers with synthetic releases; status lists exercise the actual
Focus renderer with synthetic sessions. Neither makes GitHub requests or native
sends.

`npm run preview:test` starts a loopback browser fixture with synthetic sessions,
an isolated temporary settings directory and fake suggestions. It has no SDK
connection, real inference, desktop control, native sends or approvals. Stop it
with Ctrl+C to remove its temporary settings. Use it to exercise responsive
layout, All/Included counts, parent/child overrides, guidance drafts and card
actions without touching actual conversations.
