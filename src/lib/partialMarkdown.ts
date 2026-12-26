/**
 * Settle the end of a reply that is still streaming in. Markdown that has only half arrived is
 * held back or closed, so symbols never flash and a paragraph never turns into a heading or table.
 * Only the display is affected, and only for a moment: the finished reply is shown in full.
 */
export function settlePartialMarkdown(text: string): string {
    const lines = text.split('\n');
    const inCodeBlock = lines.filter(line => /^\s*```/.test(line)).length % 2 === 1;
    if (inCodeBlock) return text.replace(/\n\s*`{1,2}$/, '\n');

    let last = lines.pop() ?? '';
    // A link until its closing parenthesis, and a trailing marker that may open or close a span.
    last = last.replace(/!?\[[^\]]*(\](\([^)]*)?)?$/, '').replace(/[*_`]+$/, '');

    // Close bold, italic and code spans that are still open.
    const prose = last.replace(/`[^`]*`?/g, '');
    const closers = [
        last.split('`').length % 2 === 0 && '`',
        /(^|[\s("'])\*[^\s*][^*]*$/.test(prose.replaceAll('**', '')) && '*',
        prose.split('**').length % 2 === 0 && '**',
    ].filter(Boolean).join('');
    if (closers) last = last.trimEnd() + closers;

    // "-" under a paragraph would make it a heading until the list item's text arrives.
    if (/^\s*([-+*=#>~`|]+|\d+[.)]?)\s*$/.test(last)) last = '';

    // A table is only a table once the row of dashes under its header is complete.
    let start = lines.length;
    while (start > 0 && /^\s*\|/.test(lines[start - 1])) start--;
    const rows = lines.length - start;
    if (rows < 2 && (/^\s*\|/.test(last) || (rows === 1 && !last))) return lines.slice(0, start).join('\n');

    return [...lines, last].join('\n');
}
