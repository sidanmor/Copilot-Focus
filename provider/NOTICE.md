# Next prompt suggestions

The engine, native session observer, generator, original canvas and tests were
adapted from [sidanmor/copilot-next-prompt-suggestions](https://github.com/sidanmor/copilot-next-prompt-suggestions),
commit `c3e8a813936ba26ebf6cfcd8d159f58ca72192ca`, under the accompanying MIT license.

Focus changes add an eagerly available, authenticated, session-bound loopback
provider and a user-local discovery registry. Closing the original canvas no
longer closes the provider. Focus and the original canvas share one controller,
one inference worker per generation, and the owning session's native sender.
Focus polls do not suppress automatic opening of the separate canvas. A user's
explicit panel close still suppresses automatic reopening until reload.

Completed-exchange recovery and idle/stop-hook ordering support were adapted
from upstream commit `1cd1d35bafb2e41f3221140bed31e787001548d8`.
Focus retains its bounded 12,000-character context and immediate Auto re-enable
behavior. Retained panels initialize from the callback's live session handle,
sharing the same controller and provider as the eager observer.

The upstream repository is not modified or pushed by this project. The installer
updates the user's existing `next-prompt-suggestions` extension rather than adding
a second generator under another extension ID. The Focus plugin packages the same
two runtime entrypoints as an alternative installation source. Do not
simultaneously enable a second copy contributed by a user extension, plugin or
project.
