// Shapes returned by @devnotes/server.
export type Status = 'active' | 'paused' | 'done';

export interface ProjectSummary { slug: string; name: string; status: Status; path?: string; updated: string; leftOff?: string }
export interface Project {
  slug: string; name: string; status: Status; path?: string; tags: string[];
  created: string; updated: string; sections: Record<string, string>; version: string;
}
export interface Link { id: string; project: string; title: string; url: string; why?: string }
export interface Todo { id: string; project: string; text: string; done: boolean }
export interface Task { id: string; project: string; title: string; column: string; due?: string }
export interface JournalEntry { id: string; date: string; time: string; project: string; source: string; text: string }
export interface NoteSummary { id: string; project: string; title: string; tags: string[]; source: string; created: string; updated: string; snippet: string }
export interface Note extends Omit<NoteSummary, 'snippet'> { body: string; version: string; file: string }
export interface ProjectHomeData { project: Project; links: Link[]; todos: Todo[]; tasks: Task[]; notes: NoteSummary[]; journal: JournalEntry[] }
export interface SearchHit { id: string; kind: 'project' | 'note' | 'link' | 'todo' | 'task' | 'journal'; project: string; title: string; snippet: string; score: number }
export interface TrashRecord { trashId: string; kind: 'file' | 'item' | 'journal' | 'credential' | 'version'; label: string; from: string; section?: string; deletedAt: string }
export interface BoardData { columns: string[]; tasks: Task[] }
export interface ChangeEvent { type: 'add' | 'change' | 'unlink'; rel: string }
export type CredentialType = 'password' | 'login' | 'api-key' | 'token' | 'connection-string' | 'other';
export interface Credential {
  id: string; name: string; project: string; type: CredentialType; env?: string; username?: string;
  rotateDays?: number; expires?: string; usedBy?: string; created: string; updated: string;
  valueSetAt?: string; lastUsed?: string; version: string; hasValue: boolean;
}
export interface CredentialLogEntry { at: string; id: string; action: string; by: 'you' | 'claude'; detail?: string }
