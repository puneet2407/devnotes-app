# Security

Please report security problems privately: on this repository's **Security** tab, choose **Report a
vulnerability**. Don't open a public issue for them, and don't include real secrets or your own notes.

Only the latest version gets fixes.

What Devnotes tries to guarantee, so what counts as a problem:

- Nothing in a note can run code in the dashboard or make it contact another server.
- Other websites open in your browser can't read or change your notes.
- The Devnotes tools can't delete anything for good, or reach files outside the notes folder. (Claude Code's own
  file and shell tools can, with your permission; that is not something Devnotes controls.)
- Session summaries send nothing until you turn them on. Hiding secrets in them is best effort: a pattern it
  misses is worth reporting, but is a known limit.
- Credentials (off by default) never show their values to Claude, except as described under "What the masking
  does not do" in [docs/CREDENTIALS.md](docs/CREDENTIALS.md).
