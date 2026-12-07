import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Marked } from 'marked';
import { instagramUrl, policyGroups } from '../src/policies.js';

const markdown = new Marked({
  renderer: {
    html() { return ''; },
    heading({ depth, tokens }) {
      const level = Math.min(6, depth + 1);
      return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`;
    },
    link(token) {
      if (token.href === instagramUrl) {
        return `<a href="${instagramUrl}" target="_blank" rel="noopener noreferrer">${this.parser.parseInline(token.tokens)}</a>`;
      }
      if (/^(?:\/policies#[a-z-]+$|https:\/\/|mailto:)/.test(token.href)) return false;
      return this.parser.parseInline(token.tokens);
    },
    image() { return ''; },
  },
});

const render = source => markdown.parse(source.replace(/<!--[\s\S]*?-->/g, ''));

export async function loadPolicyContent() {
  const entries = await Promise.all(policyGroups.flatMap(group => group.sections.map(async section => {
    const source = await readFile(new URL(`docs/policies/${section.file}`, import.meta.url), 'utf8');
    const [beforeChart, afterChart] = source.split(/<!-- SIZE_CHART:[\s\S]*?-->/);
    return [section.id, {
      html: render(beforeChart),
      ...(section.id === 'returns-refunds'
        ? { finalSale: render(source.split(/^## Final sale\s*$/m)[1].trim().split(/\n\s*\n/)[0]) }
        : {}),
      afterChart: afterChart === undefined ? null : render(afterChart),
    }];
  })));
  const sections = Object.fromEntries(entries);
  const version = createHash('sha256').update(JSON.stringify(sections)).digest('hex');
  return { sections, version };
}
