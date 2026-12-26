/** Rules for a library's Resources page. The admin form and the API share them. */

export interface ResourceLink {
    title: string;
    description: string;
    url: string;
}

export interface LibraryResources {
    notice: string;
    links: ResourceLink[];
}

export type LinkErrors = Partial<Record<keyof ResourceLink, string>>;

export const MAX_RESOURCE_LINKS = 6;
// The address limit also keeps each QR code coarse enough for a phone to read.
export const RESOURCE_LIMITS = { notice: 300, title: 80, description: 160, url: 250 };

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** Return the normalized web address, or null for anything a patron should not open. */
export function parseResourceUrl(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    // The URL parser silently drops tabs and newlines, so refuse them first.
    if (!/^https?:\/\//i.test(text) || CONTROL_CHARACTERS.test(text)) return null;
    try {
        const url = new URL(text);
        // "https://library.org@example.com" opens example.com. Refuse the disguise.
        if (url.username || url.password) return null;
        return url.href.length <= RESOURCE_LIMITS.url ? url.href : null;
    } catch {
        return null;
    }
}

export function checkResourceLink(link: ResourceLink): LinkErrors {
    const errors: LinkErrors = {};
    const { title, description } = RESOURCE_LIMITS;
    if (!link.title.trim()) errors.title = 'Enter a title.';
    else if (link.title.trim().length > title || CONTROL_CHARACTERS.test(link.title)) {
        errors.title = `Use one line of up to ${title} characters.`;
    }
    if (link.description.trim().length > description || CONTROL_CHARACTERS.test(link.description)) {
        errors.description = `Use one line of up to ${description} characters.`;
    }
    if (!parseResourceUrl(link.url)) {
        errors.url = `Enter a full web address that starts with https:// or http://, up to ${RESOURCE_LIMITS.url} characters.`;
    }
    return errors;
}

export const isBlankLink = (link: ResourceLink) => !(link.title + link.description + link.url).trim();

function isLink(value: unknown): value is ResourceLink {
    if (typeof value !== 'object' || value === null) return false;
    const link = value as Record<string, unknown>;
    return ['title', 'description', 'url'].every((key) => typeof link[key] === 'string');
}

/** Check what an admin submitted. Returns clean values to store, or the first problem. */
export function parseLibraryResources(body: unknown): LibraryResources | { error: string } {
    const { notice, links } = (body ?? {}) as Record<string, unknown>;
    if (typeof notice !== 'string' || !Array.isArray(links) || !links.every(isLink)) {
        return { error: 'Send a notice and a list of links.' };
    }
    const text = notice.replace(/\r\n?/g, '\n').trim();
    if (text.length > RESOURCE_LIMITS.notice || CONTROL_CHARACTERS.test(text.replaceAll('\n', ''))) {
        return { error: `Use up to ${RESOURCE_LIMITS.notice} characters for the notice.` };
    }
    if (links.length > MAX_RESOURCE_LINKS) return { error: `Use up to ${MAX_RESOURCE_LINKS} links.` };
    for (const [index, link] of links.entries()) {
        const [problem] = Object.values(checkResourceLink(link));
        if (problem) return { error: `Link ${index + 1}: ${problem}` };
    }
    return { notice: text, links: cleanLinks(links) };
}

/** Keep only links that are safe to show, whatever is in the database. */
export function cleanLinks(value: unknown): ResourceLink[] {
    if (!Array.isArray(value)) return [];
    return value.filter(isLink).flatMap((link) => {
        const url = parseResourceUrl(link.url);
        return url ? [{ title: link.title.trim(), description: link.description.trim(), url }] : [];
    });
}
