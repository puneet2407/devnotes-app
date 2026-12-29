import { MASK, maskValues } from '@devnotes/keychain';

/**
 * Hides secrets in text that is about to be sent to Claude or saved from its reply. It recognises known
 * key formats, "password: x" style labels and long random strings. When unsure it hides: a summary with
 * one word too few is fine, one with a password is not. It can't know that an unlabelled, ordinary
 * looking word is a password.
 */
export interface Redactor {
  /** Remember the secrets in `text`, so `clean` also hides them where nothing marks them as secret. */
  learn(text: string): void;
  clean(text: string): string;
}

// Whole match is the secret.
const FORMATS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}-----|$)/g, // cut off: hide the rest
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS key id
  /\b(?:gh[pousr]_|github_pat_|glpat-|npm_|pypi-|hf_|dop_v1_|shp(?:at|ss|ca)_|sbp_|whsec_|GOCSPX-|xapp-|xox[a-z]-|ya29\.)[\w.-]{10,}/g,
  /\b[srp]k_(?:live|test)_\w{10,}/g, // Stripe
  /(?<![\w-])sk-(?=[\w-]*\d)[\w-]{16,}/g, // Anthropic, OpenAI
  /\bAIza[\w-]{30,}/g, // Google
  /\bSG\.[\w-]{16,}\.[\w-]{16,}/g, // SendGrid
  /\b\d{8,10}:AA[\w-]{30,}/g, // Telegram
  /\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g, // JWT
  /(?<=hooks\.slack\.com\/(?:services|workflows)\/)[\w/-]+/g,
  /(?<=discord(?:app)?\.com\/api\/webhooks\/)[\w/-]+/g,
];

const PASSWORD = String.raw`pass(?:word|wd|code)|pwd|[a-z0-9]_pass\b|\bpass(?==)`;
const LABEL = String.raw`${PASSWORD}|secret(?!ar)|token(?!i[sz])|credential|(?:api|access|private|auth|signing|encryption|license|master|account|storage|shared|service)[ _-]?key`;
const QUOTED = String.raw`(?<q>\\?["'\x60])(?<quoted>(?:(?!\k<q>)[^\n]){3,}?)\k<q>`;

// The secret is in a named group; what is around it stays.
const LABELLED: RegExp[] = [
  // password: x   DB_PASSWORD=x   "apiKey": "x"   **Token:** x   | secret | x |   --token x
  new RegExp(String.raw`(?<label>${LABEL})[\w-]{0,40}[\\"'\x60*]{0,3}\s*(?:[:=|]=?>?)[*]{0,2}\s*(?:${QUOTED}|(?<bare>\S{3,}))`, 'gi'),
  new RegExp(String.raw`(?<flag>--?)[\w-]{0,40}(?<label>${LABEL})[\w-]{0,40}\s+(?:${QUOTED}|(?<bare>[^\s-]\S{2,}))`, 'gi'),
  // the password for the db is x   changed the token to x   password x
  new RegExp(String.raw`(?<prose>)(?<label>\bpin\b|${LABEL})s?(?:\s+(?:for|of|on)(?:\s+[\w@.'-]{1,40}){1,4}?(?=\s+(?:is|was|to|as)\b))?\s+(?<link>(?:(?:is|was|to|as|be|now|set|changed)[:\s]\s*){0,3})(?:${QUOTED}|(?<bare>\S{4,}))`, 'gi'),
  // words with spaces: hide the rest of the line
  /(?:passphrase|(?:seed|recovery|backup)[ _-](?:phrase|codes?|keys?)|mnemonic)["'`*]{0,3}(?:\s*[:=]|\s+(?:is|are))[*]{0,2}\s*(?<rest>[^\n]{3,})/gi,
  /\b(?:set-)?cookie:\s*(?<rest>[^\n]*=[^\n]*)/gi,
  // postgres://user:x@host   (not http://host:8080/a@b)
  /:\/\/[^\s:/@]{0,200}:(?!\d+(?:[/?#]|$))(?<url>[^\s"'`<>]+)@/g,
  /\b(?:bearer|basic)\s+(?<auth>[\w.~+/=-]{8,})/gi,
  /\s(?:-u|--user)[ =]["']?[^\s:"']+:(?!\d+\b)(?<url>[^\s"']+)/g, // curl -u user:x
];

// What follows a label but isn't a secret: types, states, references, calls, links, paths.
const WORDS = /^(?:string|number|boolean|bool|str|int|null|undefined|none|nil|true|false|any|unknown|void|empty|missing|required|optional|invalid|valid|expired|wrong|incorrect|redacted|hidden|sha-?\d+|base64(?:url)?|utf-?8|oauth2?|bcrypt|see|the|not|n\/a|tbd|todo|field|input|reset|stored|moved|changed|argon2(?:id)?|h?s256)$/i;
const REFERENCE = /^(?:\$|%|<|\{|\[|(?:await|new|process|os|import|this|self|config|env|req|res|props|options|opts|input|params|args|body|user|data|settings)\b[.\s]|[\w$.]+\(|https?:\/\/)/;
const LOCATION = /^(?:~|\.{1,2})?\/[\w./-]+$/;

const classOf = (c: string) => (/[a-z]/.test(c) ? 'a' : /[A-Z]/.test(c) ? 'A' : /\d/.test(c) ? '0' : '-');
/** Random strings switch between lower case, upper case and digits far more often than names do. */
function looksRandom(s: string): boolean {
  if (/^[0-9a-f]+$/i.test(s)) return s.length >= 32 && s.length !== 40 && /\d/.test(s) && /[a-f]/i.test(s); // 40: a git commit
  if (!/[a-z]/.test(s) || !/[A-Z]/.test(s) || !/\d/.test(s)) return false;
  let turns = 0;
  for (let i = 1; i < s.length; i++) if (classOf(s[i]!) !== classOf(s[i - 1]!)) turns++;
  return turns / (s.length - 1) >= 0.42;
}

function isSecret(value: string, g: Record<string, string | undefined>): boolean {
  if (value.includes(MASK[0]!) || WORDS.test(value) || REFERENCE.test(value)) return false;
  if (g.label === undefined) return g.auth === undefined || /\d/.test(value) || /[a-z][A-Z]/.test(value);
  if (new RegExp(`^(?:${PASSWORD}|pin)$`, 'i').test(g.label) && g.prose === undefined) return true;
  if (LOCATION.test(value)) return false;
  const pin = /^(?:pin|pass|pwd)/i.test(g.label);
  if (/^[\d.,]+[km%]?$/i.test(value)) return pin; // "max_tokens: 4096"
  if (g.quoted !== undefined && g.link !== '') return !/\s/.test(value) || g.prose === undefined;
  if (g.link === '') return /\d/.test(value) && /[a-z]/i.test(value) && value.length >= 6 && !/[/(]|\.[a-z]{1,4}$/.test(value); // "token abc123"
  // "the token is expired", "token: rotate it": ordinary words
  return !/^\(?[a-z]+(?:['’/–—-][a-z]+)*[!?…]*$/i.test(value) || (g.prose === undefined && /[a-z][A-Z]/.test(value));
}

const trimEnd = (s: string) => s.replace(/["'`,;:.)\]}>*|\\]+$/, '');

/** `text` with every recognised secret hidden; `found` gets the ones worth looking for elsewhere. */
function scan(text: string, found: (secret: string) => void): string {
  for (const re of FORMATS) text = text.replace(re, (m) => { found(m); return MASK; });
  for (const re of LABELLED) {
    let out = '';
    let done = 0; // text up to here is in `out`
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const g = m.groups!;
      const raw = g.quoted ?? g.rest ?? g.url ?? g.auth ?? g.bare!;
      const value = g.bare !== undefined ? trimEnd(raw) : raw;
      if (value.length < 3 || !isSecret(value, g)) {
        // Go on right after the label: the rejected "value" may itself be a label ("secret token: x").
        if (g.label !== undefined) re.lastIndex = m.index + m[0].indexOf(g.label) + g.label.length;
        continue;
      }
      found(value);
      const at = m.index + m[0].lastIndexOf(value);
      out += text.slice(done, at) + MASK;
      done = at + value.length;
      re.lastIndex = Math.max(done, m.index + 1);
    }
    text = out + text.slice(done);
  }
  return text
    .replace(/(?<![\w/+=.-])[A-Za-z0-9/+]{40}(?![\w/+=-])/g, (m) => (looksRandom(m) ? MASK : m)) // AWS secret keys have slashes
    .replace(/[\w+=-]{20,}/g, (m) => (looksRandom(m) ? MASK : m));
}

export function createRedactor(): Redactor {
  const known = new Set<string>();
  const remember = (v: string) => {
    // Only what can't be an ordinary word or number elsewhere in the text.
    for (const s of [v, v.split(/[&;,]/)[0]!]) if (s.length >= 6 && /\d/.test(s) && /[a-z]/i.test(s)) known.add(s);
  };
  return {
    learn: (text) => { scan(text, remember); },
    clean: (text) => maskValues(scan(text, remember), [...known]).text,
  };
}
