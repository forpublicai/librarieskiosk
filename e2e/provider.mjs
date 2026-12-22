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
    const video = path === '/api/generate-video' || path === '/api/video/status?requestId=clip';
    const status = path === '/api/video/status?requestId=clip';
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
            assert.equal(data.prompt, 'Blue sky');
            return Response.json({ runId: 'clip', status: 'QUEUED' });
        case '/api/video/status?requestId=clip':
            return Response.json({ status: 'COMPLETED', videoUrl: 'data:video/webm;base64,' + readFileSync('e2e/blue.webm', 'base64') });
        case '/api/v1/chat/completions':
            assert.equal(request.headers.get('accept'), 'text/event-stream');
            assert.equal(data.stream, true);
            if (data.messages.at(-1).content === 'Rejected prompt') {
                return new Response('Prompt declined', { status: 400 });
            }
            return streamReply(data.messages.at(-1).content);
        default:
            assert.fail('Unexpected NanoGPT path: ' + path);
    }
};

function streamReply(prompt) {
    const event = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n';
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
