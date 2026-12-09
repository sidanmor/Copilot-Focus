# Next prompt suggestions

The engine, native session observer, generator, original canvas and tests were
adapted from [sidanmor/copilot-next-prompt-suggestions](https://github.com/sidanmor/copilot-next-prompt-suggestions),
commit `c3e8a813936ba26ebf6cfcd8d159f58ca72192ca`, under the accompanying MIT license.

Focus changes add an eagerly available, authenticated, session-bound loopback
provider and a user-local discovery registry. Closing the original canvas no
longer closes the provider. Focus and the original canvas share one controller,
one inference worker per generation, and the owning session's native sender.
An authenticated Focus view suppresses automatic opening of the separate canvas
for that provider lifetime; manually opening it still works.

The upstream repository is not modified or pushed by this project. The installer
updates the user's existing `next-prompt-suggestions` extension rather than adding
a second generator under another extension ID. Do not simultaneously enable a
second copy contributed by a plugin or project.
