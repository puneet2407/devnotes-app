import { z } from 'zod';

export const ProjectStatus = z.enum(['active', 'paused', 'done']);
export const Source = z.enum(['you', 'claude']);

export const ProjectMeta = z.object({
  id: z.string(),
  type: z.literal('project'),
  name: z.string().min(1),
  status: ProjectStatus.default('active'),
  path: z.string().optional(),
  tags: z.array(z.string()).default([]),
  created: z.string(),
  updated: z.string(),
});
export type ProjectMeta = z.infer<typeof ProjectMeta>;

export const NoteMeta = z.object({
  id: z.string(),
  type: z.literal('note'),
  project: z.string(),
  title: z.string().min(1),
  tags: z.array(z.string()).default([]),
  source: Source.default('you'),
  created: z.string(),
  updated: z.string(),
});
export type NoteMeta = z.infer<typeof NoteMeta>;

export const CredentialType = z.enum(['password', 'login', 'api-key', 'token', 'connection-string', 'other']);
export type CredentialType = z.infer<typeof CredentialType>;
export const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const ymdDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

/**
 * What `.vault.json` keeps about a credential. Never the value: that is only in the Keychain.
 * `.strict()` makes any unknown key (a stray `value`, say) an error instead of a write.
 */
export const CredentialMeta = z.object({
  id: z.string(),
  name: z.string().trim().min(1),
  project: z.string(),
  type: CredentialType.default('other'),
  env: z.string().regex(ENV_NAME, 'env names look like STRIPE_SECRET_KEY').optional(),
  username: z.string().optional(),
  rotateDays: z.number().int().positive().optional(),
  expires: ymdDate.optional(),
  usedBy: z.string().optional(),
  created: z.string(),
  updated: z.string(),
  /** When a value was last stored in the Keychain (absent: placeholder with no value yet). */
  valueSetAt: z.string().optional(),
  lastUsed: z.string().optional(),
}).strict();
export type CredentialMeta = z.infer<typeof CredentialMeta>;
export interface Credential extends CredentialMeta, Versioned {}
export type CredentialInput = Pick<CredentialMeta, 'name' | 'project'> &
  Partial<Pick<CredentialMeta, 'type' | 'env' | 'username' | 'rotateDays' | 'expires' | 'usedBy'>>;
export type CredentialPatch = Partial<Omit<CredentialInput, 'project'>> & { project?: string };
export interface CredentialLogEntry { at: string; id: string; action: string; by: 'you' | 'claude'; detail?: string }

/** The user's own choices, in `.devnotes/settings.json`. Set from the dashboard or a slash command, never by an MCP tool. */
export interface Settings {
  /** Send a digest of each finished Claude Code session to Claude for a summary. Off unless this is exactly true. */
  sessionSummaries?: boolean;
  /** When the plugin told the user, once, that summaries exist. */
  summariesOfferedAt?: string;
  /** The credentials page and tools. Off unless this is exactly true, which only editing the file does: docs/CREDENTIALS.md. */
  credentials?: boolean;
}

export const DEFAULT_SECTIONS = [
  'What it is',
  'Where it lives',
  'How to run',
  'Services and accounts',
  'Decisions and gotchas',
  'Where you left off',
] as const;

export const DEFAULT_COLUMNS = ['Backlog', 'This week', 'In progress', 'Done'] as const;

export interface Versioned { version: string }

export interface Project extends Versioned {
  slug: string;
  meta: ProjectMeta;
  sections: Record<string, string>;
  file: string;
}

export interface ProjectSummary {
  slug: string;
  name: string;
  status: ProjectMeta['status'];
  path?: string;
  updated: string;
  leftOff?: string;
}

export interface Note extends Versioned {
  meta: NoteMeta;
  body: string;
  file: string;
}

export interface Link { id: string; project: string; title: string; url: string; why?: string }
export interface Todo { id: string; project: string; text: string; done: boolean }
export interface Task { id: string; project: string; title: string; column: string; due?: string }

export interface JournalEntry {
  id: string;
  date: string;
  time: string;
  project: string; // project slug or "general"
  source: 'you' | 'session' | string;
  text: string;
}

export interface TrashRecord {
  trashId: string;
  /** `version`: text that an update by Claude (or "Keep mine") replaced; restoring swaps it back in. */
  kind: 'file' | 'item' | 'journal' | 'credential' | 'version';
  label: string;
  from: string;        // path relative to the root
  section?: string;    // the "## " section it was in (list items, versions of a card section)
  raw?: string;        // the exact text removed; for a version of a note, its whole file
  deletedAt: string;
}

/** Hit list for the search index. */
export interface SearchDoc {
  id: string;
  kind: 'project' | 'note' | 'link' | 'todo' | 'task' | 'journal';
  project: string;
  title: string;
  body: string;
  path: string;
}
