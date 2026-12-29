import ReactMarkdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

// The only links a reply may open. Everything else (javascript:, data:, kiosk pages) stays plain text.
const webAddress = (url: string) => (/^https?:\/\//i.test(url) ? url : '');

const withoutScheme = (url: string) => url.replace(/^https?:\/\//i, '').replace(/\/$/, '');

/** Shown after a link's text, so a patron sees where it leads, also on paper. */
function Address({ url }: { url: string }) {
    return <span className="lk-md__address"> ({withoutScheme(url)})</span>;
}

const COMPONENTS: Components = {
    // The page owns the h1, so a reply's headings start one level down.
    h1: 'h2',
    h2: 'h3',
    h3: 'h4',
    h4: 'h5',
    h5: 'h6',
    a({ href, children }) {
        if (!href) return <>{children}</>;
        const showsAddress = typeof children === 'string' && withoutScheme(children) === withoutScheme(href);
        return (
            <>
                <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
                {!showsAddress && <Address url={href} />}
            </>
        );
    },
    // Never load a picture an AI reply points to: the request itself could leak what was typed.
    img({ src, alt }) {
        return <>{alt || 'Image'}{typeof src === 'string' && src && <Address url={src} />}</>;
    },
    table({ children }) {
        return <div className="lk-md__table"><table>{children}</table></div>;
    },
};

/**
 * An AI reply as headings, lists, tables, links and code. It builds React elements and never sets
 * innerHTML, so HTML in a reply shows as plain text.
 */
export default function Markdown({ text }: { text: string }) {
    return (
        <div className="lk-md">
            <ReactMarkdown
                remarkPlugins={[[remarkGfm, { singleTilde: false }], remarkBreaks]}
                urlTransform={webAddress}
                components={COMPONENTS}
            >
                {text}
            </ReactMarkdown>
        </div>
    );
}
