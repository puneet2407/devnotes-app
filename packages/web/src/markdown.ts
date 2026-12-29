import MarkdownIt from 'markdown-it';

// Raw HTML is off: notes render as markdown only, so nothing in a note can run script here.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
const defaultLink = md.renderer.rules.link_open ?? ((tokens, i, opts, _env, self) => self.renderToken(tokens, i, opts));
md.renderer.rules.link_open = (tokens, i, opts, env, self) => {
  tokens[i]!.attrSet('target', '_blank');
  tokens[i]!.attrSet('rel', 'noopener noreferrer');
  return defaultLink(tokens, i, opts, env, self);
};

// An image on the web is shown as a link: loading it would tell its server that, and when, a note
// was opened. Only images embedded in the note itself (data:) are drawn.
md.renderer.rules.image = (tokens, i, opts, env, self) => {
  const t = tokens[i]!;
  const src = String(t.attrGet('src') ?? '');
  const alt = self.renderInlineAsText(t.children ?? [], opts, env);
  if (/^data:/i.test(src)) { t.attrSet('alt', alt); return self.renderToken(tokens, i, opts); }
  const label = md.utils.escapeHtml(`Image: ${alt || src}`);
  const inLink = tokens.slice(0, i).reduce((n, x) => n + (x.type === 'link_open' ? 1 : x.type === 'link_close' ? -1 : 0), 0) > 0;
  if (inLink) return label;
  return `<a href="${md.utils.escapeHtml(src)}" target="_blank" rel="noopener noreferrer" title="Not loaded automatically. Opens ${md.utils.escapeHtml(src)}">${label}</a>`;
};

export const renderMarkdown = (text: string) => md.render(text);
