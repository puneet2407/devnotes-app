import type { Devnotes, Project, Todo, Task, JournalEntry } from '@devnotes/core';

/** About 1.5k tokens. */
export const CONTEXT_LIMIT = 6000;

interface Part { heading: string; text: string; max: number }

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/**
 * The card Claude sees at the start of a session in a project folder. Sections are added in
 * priority order and the lowest ones are dropped first when the total would pass `limit`.
 */
export function renderContext(
  p: Project, data: { todos: Todo[]; tasks: Task[]; journal: JournalEntry[] }, limit = CONTEXT_LIMIT,
): string {
  const s = p.sections;
  const open = data.todos.filter((t) => !t.done);
  const board = data.tasks.filter((t) => /^(in progress|this week)$/i.test(t.column));
  const last = data.journal[0];

  const parts: Part[] = [
    { heading: 'Where you left off', text: s['Where you left off'] ?? '', max: 1200 },
    { heading: 'What it is', text: s['What it is'] ?? '', max: 500 },
    { heading: 'How to run', text: s['How to run'] ?? '', max: 1000 },
    { heading: 'Open todos', text: open.slice(0, 8).map((t) => `- ${t.text}`).join('\n') + (open.length > 8 ? `\n- …and ${open.length - 8} more` : ''), max: 900 },
    { heading: 'On the board', text: board.slice(0, 8).map((t) => `- [${t.column}] ${t.title}${t.due ? ` (due ${t.due})` : ''}`).join('\n'), max: 800 },
    { heading: 'Last journal entry', text: last ? `${last.date} ${last.time} (${last.source}): ${last.text}` : '', max: 500 },
    { heading: 'Decisions and gotchas', text: s['Decisions and gotchas'] ?? '', max: 900 },
    { heading: 'Where it lives', text: s['Where it lives'] ?? '', max: 400 },
    { heading: 'Services and accounts', text: s['Services and accounts'] ?? '', max: 400 },
  ];

  let out = [
    `# Devnotes: ${p.meta.name}`,
    `This folder is the Devnotes project "${p.slug}" (status: ${p.meta.status}). Use the devnotes MCP tools with project "${p.slug}" to read more (get_project, search, list_notes) or to save notes, links, todos and journal entries when the user asks.`,
  ].join('\n');
  for (const part of parts) {
    const text = part.text.trim();
    if (!text) continue;
    const block = `\n\n## ${part.heading}\n${clip(text, part.max)}`;
    if (out.length + block.length > limit) continue; // a lower-priority, shorter one may still fit
    out += block;
  }
  return out;
}

/** Context for `cwd`, or null when the folder isn't part of any project. */
export async function contextForCwd(dn: Devnotes, cwd: string, limit = CONTEXT_LIMIT): Promise<string | null> {
  const found = await dn.findProjectForPath(cwd);
  if (!found) return null;
  const [p, todos, tasks, journal] = await Promise.all([
    dn.getProject(found.slug), dn.listTodos(found.slug), dn.listTasks({ project: found.slug }), dn.getJournal({ project: found.slug }),
  ]);
  return renderContext(p, { todos, tasks, journal }, limit);
}
