# Credentials (off by default)

Devnotes can keep a project's passwords and API keys in the macOS Keychain and let Claude run a command
with them, after you approve it with Touch ID, without seeing the values.

It is **off** because it isn't ready for everyone:

- The Keychain helper isn't signed with an Apple developer certificate. You have to build it on your own
  Mac, and the installed plugin doesn't include it.
- The Touch ID steps have had little testing.

While it is off there is no Credentials page, the server refuses credential requests, and Claude has no
credential tools.

## Turn it on

You need the Xcode command line tools (`xcode-select --install`) and the [source install](../README.md#dashboard).

1. Add `"credentials": true` to `~/devnotes/.devnotes/settings.json` (create the file if it isn't there:
   `{ "credentials": true }`). No Devnotes tool or button changes this
   setting. (Claude Code can edit any file you let it edit, this one too; using a value still needs your Touch ID.)
2. Reload the dashboard and start a new Claude session. Claude needs a server that has the helper next to it:
   the one from `devnotes mcp`, or the plugin run from your checkout.

Set it to `false` to turn it off again. Values you stored stay in the Keychain.

## How it works

Secrets live in your macOS Keychain, never in the notes folder. `~/devnotes/.vault.json` keeps only
each credential's details (name, project, env variable, username, rotation), so it is safe to back up.

- **Dashboard** (`#/credentials`): add a credential (the value goes straight into the Keychain),
  Reveal or Copy it after Touch ID, replace the value, see its rotation date and access log.
  A revealed value hides itself after 30 seconds. Copy goes from the Keychain straight to the
  clipboard, marked so clipboard-history apps skip it, and is cleared after 30 seconds unless you
  copied something else since.
- **Claude** sees names and env variable names only. `list_credentials`, `add_credential_placeholder`
  (you fill in the value yourself) and `run_with_credentials(command, env_names)`. Each run shows a
  Touch ID prompt with the exact command. Nothing runs until you approve. The values go into that
  one command's environment, and every value (also base64, URL-encoded and JSON-escaped) is
  replaced with `••••` in the output Claude gets back. Commands are one line of at most 500
  characters, so the prompt can always show all of it.
- **What the masking does not do:** a command written to disguise a value (reverse it, say) gets
  past it. The Touch ID prompt is the real check: read the command before you approve.
- Every reveal, copy, run and refusal is in the access log (`.devnotes/credentials.log`).

The Keychain helper is a small Swift program (`packages/keychain`), built by `pnpm build` with the
Xcode command line tools. It is ad-hoc signed; if you rebuild it after changing its source, macOS
asks once whether the new build may use your existing Devnotes items ("Always Allow").

Try it by hand once (Touch ID can't be tested automatically):

1. `pnpm dashboard`, open Credentials, add one with a test value and an env name like `DEMO_KEY`.
2. Click **Reveal**: Touch ID asks; the value shows, then hides after 30 s. Try **Copy**, then paste.
3. In Claude Code: "run `echo $DEMO_KEY` with my DEMO_KEY credential". Touch ID shows the
   command; approve, and Claude gets back `••••`. Decline once too: Claude is told you said no.
