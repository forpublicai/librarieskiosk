import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { settlePartialMarkdown } from '@/lib/partialMarkdown';
import Markdown from './Markdown';

const render = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

const REPLY = `Here is a plan.

### How to write a cover letter

1. **Read** the job post
2. Match your *skills*
- Keep it to one page

| Day | Task |
|---|---:|
| Mon | Draft |

Try [USAJOBS](https://www.usajobs.gov/search) or \`print\` it.

\`\`\`txt
Dear **team**
\`\`\`

Good luck!`;

describe('Markdown', () => {
    it('renders headings, lists, tables, emphasis and code', () => {
        const html = render(REPLY);
        expect(html).toContain('<h4>How to write a cover letter</h4>');
        expect(html).toContain('<li><strong>Read</strong> the job post</li>');
        expect(html).toContain('<li>Match your <em>skills</em></li>');
        expect(html).toContain('<li>Keep it to one page</li>');
        expect(html).toContain('<th>Day</th>');
        expect(html).toContain('<td>Mon</td>');
        expect(html).toContain('<code>print</code>');
        expect(html).toContain('Dear **team**');
        expect(html).not.toMatch(/###|\|---/);
    });

    it('never adds a second page heading', () => {
        expect(render('# Title')).toContain('<h2>Title</h2>');
    });

    it('keeps single line breaks, as in an address or a poem', () => {
        expect(render('12 Main St\nPottsboro')).toMatch(/12 Main St<br\/>\s*Pottsboro/);
    });

    it('leaves approximate numbers alone', () => {
        expect(render('~5 to ~10')).toContain('~5 to ~10');
    });

    it('opens web links safely and shows the address once', () => {
        expect(render('[USAJOBS](https://www.usajobs.gov/)')).toContain(
            '<a href="https://www.usajobs.gov/" target="_blank" rel="noopener noreferrer">USAJOBS</a>'
            + '<span class="lk-md__address"> (www.usajobs.gov)</span>');
        expect(render('https://www.usajobs.gov')).not.toContain('lk-md__address');
        // A link cannot pass itself off as another site.
        expect(render('[https://bank.example](https://evil.example)')).toContain('(evil.example)');
    });

    it.each([
        '[x](javascript:alert(1))',
        '[x](JaVaScRiPt:alert(1))',
        '[x](java&#115;cript:alert(1))',
        '[x](java&Tab;script:alert(1))',
        '[x](\u0001javascript:alert(1))',
        '[x](<  javascript:alert(1)>)',
        '<javascript:alert(1)>',
        '[x][ref]\n\n[ref]: javascript:alert(1)',
        '[x](data:text/html;base64,PHNjcmlwdD4=)',
        '[x](vbscript:msgbox(1))',
        '[x](blob:https://kiosk.example/1)',
        '[x](//evil.example)',
        '[x](/api/auth/logout)',
        '![x](javascript:alert(1))',
        '![x](data:image/svg+xml;base64,PHN2Zz4=)',
    ])('does not link %j', text => {
        expect(render(text)).not.toMatch(/<a|<img|href|src/);
    });

    it.each([
        '<script>alert(1)</script>',
        'Hi <img src=x onerror=alert(1)>',
        '<a href="javascript:alert(1)">x</a>',
        '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
        '<svg/onload=alert(1)>',
        '**<b onclick=alert(1)>x</b>**',
        '| <img src=x onerror=alert(1)> |\n|---|\n| <script>x</script> |',
    ])('shows HTML %j as text', text => {
        const html = render(text);
        expect(html).toContain('&lt;');
        expect(html).not.toMatch(/<(script|img|a|iframe|svg|b)[\s/>]/);
    });

    it('does not let a link address or title break out of its attribute', () => {
        const html = render('[x](https://a.example/"onmouseover="alert(1) "\\"onclick=alert(1)")\n\n'
            + '[y](https://a.example/%22onmouseover=alert(1))');
        expect(html).not.toMatch(/ on(mouseover|click)=/);
    });

    it('does not load pictures a reply points to', () => {
        const html = render('![A cat](https://evil.example/?q=secret)');
        expect(html).toContain('A cat');
        expect(html).not.toContain('<img');
    });

    it('never flashes symbols or changes the shape of text while streaming', () => {
        const tags = (html: string) => [...html.matchAll(/<(p|h\d|ol|ul|li|table|tr|pre|a|strong|em|code)\b/g)].map(m => m[1]);
        const finished = tags(render(REPLY));
        for (let end = 1; end < REPLY.length; end++) {
            const html = render(settlePartialMarkdown(REPLY.slice(0, end)));
            const shown = html.replace(/<pre>[\s\S]*<\/pre>/, '');
            expect(shown, REPLY.slice(0, end)).not.toMatch(/\*|#|\||`|\]\(/);
            const soFar = tags(html);
            expect(soFar, REPLY.slice(0, end)).toEqual(finished.slice(0, soFar.length));
        }
    });
});
