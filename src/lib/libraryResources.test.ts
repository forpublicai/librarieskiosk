import { describe, expect, it } from 'vitest';
import {
    MAX_RESOURCE_LINKS,
    RESOURCE_LIMITS,
    checkResourceLink,
    cleanLinks,
    parseLibraryResources,
    parseResourceUrl,
} from './libraryResources';

const link = { title: 'Classes', description: 'Every Tuesday', url: 'https://library.example/classes' };

describe('parseResourceUrl', () => {
    it.each([
        ['https://library.example/classes?day=1#top', 'https://library.example/classes?day=1#top'],
        ['http://library.example', 'http://library.example/'],
        ['  HTTPS://Library.Example/A  ', 'https://library.example/A'],
    ])('accepts %j', (input, expected) => {
        expect(parseResourceUrl(input)).toBe(expected);
    });

    it.each([
        'javascript:alert(1)',
        'JavaScript:alert(1)',
        ' javascript:alert(1)//https://library.example',
        'java\nscript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'vbscript:msgbox(1)',
        'file:///etc/passwd',
        'ftp://library.example',
        'blob:https://library.example/1',
        '//library.example',
        'library.example',
        'https:library.example',
        'https://',
        'https://exa\nmple.com',
        'https://library.org@evil.example',
        'https://user:pass@library.example',
        'https://library.example/' + 'a'.repeat(RESOURCE_LIMITS.url),
        '',
        null,
        { href: 'https://library.example' },
    ])('refuses %j', (input) => {
        expect(parseResourceUrl(input)).toBeNull();
    });
});

describe('checkResourceLink', () => {
    it('names each field that needs work', () => {
        expect(checkResourceLink(link)).toEqual({});
        expect(checkResourceLink({ ...link, description: '' })).toEqual({});
        expect(Object.keys(checkResourceLink({
            title: ' ', description: 'a'.repeat(RESOURCE_LIMITS.description + 1), url: 'data:,x',
        }))).toEqual(['title', 'description', 'url']);
    });
});

describe('parseLibraryResources', () => {
    it('trims and normalizes what it stores', () => {
        expect(parseLibraryResources({
            notice: ' One\r\nTwo ',
            links: [{ title: ' Classes ', description: ' ', url: 'https://library.example', extra: 'dropped' }],
        })).toEqual({
            notice: 'One\nTwo',
            links: [{ title: 'Classes', description: '', url: 'https://library.example/' }],
        });
        expect(parseLibraryResources({ notice: '', links: [] })).toEqual({ notice: '', links: [] });
    });

    it.each([
        null,
        {},
        { notice: '', links: 'none' },
        { notice: '', links: [null] },
        { notice: '', links: [{ title: 'No address' }] },
        { notice: 'a'.repeat(RESOURCE_LIMITS.notice + 1), links: [] },
        { notice: 'null\0byte', links: [] },
        { notice: '', links: Array(MAX_RESOURCE_LINKS + 1).fill(link) },
        { notice: '', links: [link, { ...link, url: 'javascript:alert(1)' }] },
    ])('refuses %j', (body) => {
        expect(parseLibraryResources(body)).toEqual({ error: expect.any(String) });
    });
});

describe('cleanLinks', () => {
    it('drops unsafe or broken links already in the database', () => {
        expect(cleanLinks([link, { ...link, url: 'javascript:alert(1)' }, { url: link.url }, 'x'])).toEqual([link]);
        expect(cleanLinks(undefined)).toEqual([]);
    });
});
