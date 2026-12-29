import { addDays, daysAgo, today } from './dates';
import type { Credential, CredentialLogEntry, CredentialType } from './types';

export const TYPE_LABEL: Record<CredentialType, string> = {
  password: 'Password', login: 'Login', 'api-key': 'API key', token: 'Token', 'connection-string': 'Connection string', other: 'Other',
};

/** When the value should next be rotated: rotateDays after it was last stored (or created). */
export function rotationDue(c: Credential): { due: string; overdue: boolean } | null {
  if (!c.rotateDays) return null;
  const from = (c.valueSetAt ?? c.created).slice(0, 10);
  const due = addDays(from, c.rotateDays);
  return { due, overdue: due <= today() };
}

/** "expires in 3 days" / "expired" when an expiry date is within two weeks or past. */
export function expiryNote(c: Credential, now = today()): { text: string; warn: boolean } | null {
  if (!c.expires) return null;
  const days = -daysAgo(`${c.expires}T00:00:00`, new Date(`${now}T00:00:00`).getTime());
  if (days < 0) return { text: 'expired', warn: true };
  if (days === 0) return { text: 'expires today', warn: true };
  return { text: `expires in ${days} day${days === 1 ? '' : 's'}`, warn: days <= 14 };
}

/** One access-log line in words. Details are commands, already masked by the server. */
export function logSentence(e: CredentialLogEntry): string {
  const claude = e.by === 'claude';
  switch (e.action) {
    case 'ran': return `Claude ran ${e.detail ?? 'a command'} with it. You approved with Touch ID.`;
    case 'denied': return `Claude asked to run ${e.detail ?? 'a command'} with it. You said no.`;
    case 'revealed': return 'You revealed it here.';
    case 'copied': return 'You copied it to the clipboard.';
    case 'value set': return 'Value stored in the Keychain.';
    case 'created': return claude ? 'Claude added it as a placeholder, without a value.' : 'Created.';
    case 'edited': return 'Details edited.';
    case 'trashed': return 'Moved to the trash.';
    case 'restored': return 'Restored from the trash.';
    default: return `${claude ? 'Claude' : 'You'}: ${e.action}`;
  }
}
