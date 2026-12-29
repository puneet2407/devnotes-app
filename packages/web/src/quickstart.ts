export interface Command { label: string; cmd: string }

/**
 * Pull runnable commands out of a "How to run" section:
 * - every line of a fenced code block (a `# comment` line labels the command after it);
 * - `Label: \`cmd\`` and `- \`cmd\`` lines outside code blocks.
 */
export function quickStart(text: string): Command[] {
  const out: Command[] = [];
  let inCode = false;
  let label = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('```')) { inCode = !inCode; label = ''; continue; }
    if (inCode) {
      if (!line) continue;
      if (line.startsWith('#')) { label = line.replace(/^#+\s*/, ''); continue; }
      out.push({ label, cmd: line.replace(/^\$\s+/, '') });
      label = '';
      continue;
    }
    const m = /^(?:[-*]\s+)?(?:(.+?):\s*)?`([^`]+)`\s*$/.exec(line);
    if (m) out.push({ label: m[1]?.trim() ?? '', cmd: m[2]!.trim() });
  }
  return out;
}
