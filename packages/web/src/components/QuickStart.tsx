import { useState } from 'react';
import { quickStart } from '../quickstart';
import { renderMarkdown } from '../markdown';
import { Icon } from './Icon';

/** Commands from "How to run", each with a copy button. Falls back to the markdown if there are none. */
export function QuickStartView({ text }: { text: string }) {
  const commands = quickStart(text);
  const [copied, setCopied] = useState<number | null>(null);
  if (!commands.length) return <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />;
  const copy = async (i: number, cmd: string) => {
    await navigator.clipboard.writeText(cmd);
    setCopied(i);
    setTimeout(() => setCopied((c) => (c === i ? null : c)), 1500);
  };
  return (
    <ul className="commands">
      {commands.map((c, i) => (
        <li key={i}>
          {c.label && <div className="cmd-label">{c.label}</div>}
          <div className="cmd">
            <code>{c.cmd}</code>
            <button type="button" className="icon-btn" aria-label={copied === i ? 'Copied' : `Copy ${c.cmd}`} onClick={() => void copy(i, c.cmd)}>
              <Icon name={copied === i ? 'check' : 'copy'} />
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}
