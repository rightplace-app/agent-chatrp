# Signing in to a provider from the chat

Owner request, 2026-12-23: Grok Build only says "could not start. Authentication required (-32000): no auth
method id provided". The chat should offer a sign-in button that opens the default browser, while the provider's own
program runs behind it.

## What happens

1. Agent Chat starts the provider and sends `initialize`. The answer lists `authMethods`.
2. `session/new` answers `-32000`. Until now the chat took this for a failed start and never offered the methods.
3. The chat shows "Grok Build needs you to sign in." with a button for each method one click can start.
4. The button sends ACP `authenticate {methodId}`. The provider's program opens the browser, waits for the person
   and keeps the credentials in its own place. RightPlace never sees or stores them.
5. When `authenticate` is answered, the chat opens the conversation in the same process. A message written meanwhile
   waited in the queue ("Sign-in needed") and goes out now.

The program must keep running until the person is done: a sign-in whose program has ended saves nothing. So:

- The chat shows "Finish signing in to Grok Build in your browser." with Cancel while it waits.
- ACP has no way to take `authenticate` back. Cancel stops the provider and starts it again.
- Choosing another provider or folder for a new chat, or closing the page, stops the provider and with it the sign-in.
- "Try again" starts the provider anew, for a person who signed in elsewhere; a running program may not notice that.

`-32000` is also a free number for errors of any kind. Only an error whose words speak of a sign-in is taken for one;
another keeps its text.

## The providers

`authMethods` as each installed program answered `initialize` on 2026-12-23.

| Provider | One click (`agent` methods) | Needs a terminal (`terminal` methods) | Sign-in button now |
|---|---|---|---|
| Grok Build 1.0.116 | `grok.com` | none | yes |
| Codex (adapter 2.16.1) | `chat-gpt`; `api-key` needs a typed key | none | yes |
| Antigravity CLI 1.6.1 | `oauth-personal`, `agent-platform`; `gemini-api-key` needs a key | `terminal-login` | yes |
| Devin 3000.17.27 | `devin-browser` | `devin-terminal-login` | yes |
| Hermes 1.0.8 | `nous` (credentials it already has) | `hermes-setup` | only for `nous` |
| Claude Code (adapter 0.119.0) | none | `claude-ai-login`, `console-login` | no, phase 2 |
| OpenCode 2.6.6 | none | `opencode-login` | no, phase 2 |

Measured with Grok Build in an empty `GROK_HOME`: `session/new` gives the owner's exact error, and `authenticate`
starts a device-code sign-in that stays open. The owner then found Grok's page open in the browser with the code
filled in. The probe ended its program after 35 seconds, so that sign-in was not saved. No sign-in has been completed
through the chat yet, and the browser step of the other providers is not measured.

Methods that take an API key are not offered: a key typed into the chat page would pass through it and the chat's
journal.

## Phases

| Phase | What | Where | State |
|---|---|---|---|
| 1 | One-click methods, waiting, Cancel, Try again, the provider's reason when it fails | this Applet (`page/SignIn.tsx`, `page/acp/session.ts`, `page/acp/chatLog.ts`) | built; not seen in the app |
| 2 | `terminal` methods (Claude Code, OpenCode, Hermes setup) | Core, then a button here | not built |
| 3 | The same sign-in in Settings > AI tools | Core UI | not built |

## Phase 2: terminal methods

ACP's rule: the client runs the same program it starts for the chat, with the method's `args` and `env` added, in an
interactive terminal; afterwards it starts the provider again. Some of these only open a browser
(`claude auth login`), others ask questions first (OpenCode asks which service, Hermes which provider), so a real
terminal is needed for all of them.

An Applet cannot do this today: `agents.start` takes no arguments, on purpose. The addition is general, for any Applet
with `agents:run`:

- `agents.signIn {key, methodId}`: `key` names a running agent of the caller. Core takes `args` and `env` from that
  agent's own `initialize` answer, which passed through Core, and never from the page.
- Core shows its own window with a terminal in it and the exact command above it. The Applet can neither read nor type
  there, so a pasted code or key stays out of the chat and its journal.
- `env` that changes `PATH`, `DYLD_*`, `LD_*` or `NODE_OPTIONS` is refused.
- The answer is `{finished, exitCode}`. The chat then does what "Try again" does.

It needs a RightPlace Core desktop build (Rust/Tauri) and a Core UI build for the window. macOS, Windows and Linux use
the terminal engine Core already has.
