// Loaded only by the test server. All browser requests still go through Next.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== 'https://nano-gpt.com') return realFetch(input, init);

    const request = new Request(input, init);
    const path = url.pathname + url.search;
    const status = path === '/api/video/status?requestId=clip' || path === '/api/video/status?requestId=refused';
    const video = status || path === '/api/generate-video';
    assert.equal(request.method, status ? 'GET' : 'POST');
    assert.equal(request.headers.get(video ? 'x-api-key' : 'authorization'),
        video ? 'local-branch' : 'Bearer local-branch');
    if (!status) assert.equal(request.headers.get('content-type'), 'application/json');

    const data = status ? null : await request.json();
    switch (path) {
        case '/api/v1/images/generations':
            assert.equal(data.prompt, 'A blue lake');
            return Response.json({ data: [{ b64_json: readFileSync('public/images/lib-logo.png', 'base64') }] });
        case '/api/v1/audio/speech':
            assert.match(data.input, /Piano melody/);
            return new Response(readFileSync('e2e/tone.ogg'), { headers: { 'content-type': 'audio/ogg' } });
        case '/api/generate-video':
            assert.match(data.prompt, /^(Blue|Refused) sky$/);
            return Response.json({ runId: data.prompt === 'Blue sky' ? 'clip' : 'refused', status: 'QUEUED' });
        case '/api/video/status?requestId=refused':
            return Response.json({ status: 'FAILED', error: 'Clip refused.' });
        case '/api/video/status?requestId=clip':
            return Response.json({ status: 'COMPLETED', videoUrl: 'data:video/webm;base64,' + readFileSync('e2e/blue.webm', 'base64') });
        case '/api/v1/chat/completions':
            assert.equal(request.headers.get('accept'), 'text/event-stream');
            assert.equal(data.stream, true);
            if (data.messages.at(-1).content === 'Rejected prompt') {
                return new Response('Prompt declined', { status: 400 });
            }
            if (data.messages.at(-1).content === 'Cover letter help') return streamFormattedReply();
            return streamReply(data.messages.at(-1).content);
        default:
            assert.fail('Unexpected NanoGPT path: ' + path);
    }
};

const event = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n';

// Common AI formatting, hostile markup and enough steps to fill more than one printed page.
function streamFormattedReply() {
    const reply = `### How to write a cover letter

Start with **one clear reason** you want the job.

- Read the job post
- Match your skills

| Day | Task |
|---|---|
| Monday | Write a draft |

Search [USAJOBS](https://www.usajobs.gov/search) for openings.

[Bad link](javascript:window.hacked=1) and [bad data](data:text/html,hacked)

<script>window.hacked=1</script><img src=x onerror="window.hacked=1">

${Array.from({ length: 40 }, (_, i) => `${i + 1}. Step ${i + 1}`).join('\n')}

Sign your name last.`;
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({
        async start(controller) {
            for (const [piece] of reply.matchAll(/[^]{1,12}/g)) {
                controller.enqueue(encoder.encode(event(piece)));
                await delay(5);
            }
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
        },
    }), { headers: { 'content-type': 'text/event-stream' } });
}

function streamReply(prompt) {
    const middle = event('café ☕');
    const split = middle.indexOf('fé');
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({
        async start(controller) {
            // Deliver a complete event and only part of the next JSON string per read.
            controller.enqueue(encoder.encode(event('Answer: ') + middle.slice(0, split)));
            await delay(250);
            controller.enqueue(encoder.encode(middle.slice(split) + event(' for ' + prompt) + 'data: [DONE]\n\n'));
            controller.close();
        },
    }), { headers: { 'content-type': 'text/event-stream' } });
}
