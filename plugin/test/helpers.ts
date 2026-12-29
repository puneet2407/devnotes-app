import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Devnotes } from '@devnotes/core';

export async function tempNotebook() {
  const root = await mkdtemp(path.join(tmpdir(), 'devnotes-plugin-'));
  let seq = 0;
  const dn = new Devnotes({ root, now: () => new Date(2026, 11, 16, 21, 40), newId: () => `ID${String(++seq).padStart(4, '0')}` });
  await dn.init();
  return { root, dn, cleanup: () => rm(root, { recursive: true, force: true }) };
}

/** Lines of a Claude Code transcript (JSONL), in its real shape. */
export const t = {
  user: (text: string, extra: object = {}) => ({ type: 'user', isSidechain: false, message: { role: 'user', content: text }, ...extra }),
  userBlocks: (blocks: object[]) => ({ type: 'user', isSidechain: false, message: { role: 'user', content: blocks } }),
  toolResult: (text: string) => ({ type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: text }] } }),
  claude: (...blocks: object[]) => ({ type: 'assistant', isSidechain: false, message: { role: 'assistant', content: blocks } }),
  text: (text: string) => ({ type: 'text', text }),
  thinking: (thinking: string) => ({ type: 'thinking', thinking }),
  edit: (file: string) => ({ type: 'tool_use', name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' } }),
  bash: (command: string) => ({ type: 'tool_use', name: 'Bash', input: { command } }),
  meta: (type: string) => ({ type, data: 'noise' }),
};

export async function writeTranscript(dir: string, lines: object[], name = 'session.jsonl') {
  const file = path.join(dir, name);
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}
