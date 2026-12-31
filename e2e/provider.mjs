// Loaded only by the test server. All browser requests still go through Next.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const realFetch = globalThis.fetch;
const guideQuestion = 'I live at 123 Maple Way. Where is the bus stop?';
globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== 'https://nano-gpt.com') return realFetch(input, init);

    const request = new Request(input, init);
    const path = url.pathname + url.search;
    if (path === '/api/v1/systemone') {
        assert.equal(request.method, 'POST');
        assert.equal(request.headers.get('content-type'), 'application/json');
        assert.equal(request.headers.get('x-nanogpt-api-key-masking'), 'off');
        const { privacy } = JSON.parse(readFileSync('config/models.json', 'utf8'));
        const body = await request.json();
        const guide = body.state === guideQuestion;
        assert.equal(request.headers.get('authorization'), guide ? 'Bearer local-test' : 'Bearer local-branch');
        assert.equal(typeof body.state, 'string');
        assert.deepEqual(body, { model: privacy.flash.model, state: body.state, questions: privacy.questions });
        const warn = guide || body.state.startsWith('Edit my resume');
        const block = body.state === 'Test government ID';
        if (block || warn) await delay(500);
        const score = (noul) => ({ type: 'noul', noul });
        return Response.json({ answers: { secret: score(0), number: score(Number(block)), private: score(Number(warn)) } });
    }
    const video = path === '/api/generate-video' || path === '/api/video/status?requestId=clip';
    const status = path === '/api/video/status?requestId=clip';
    assert.equal(request.method, status ? 'GET' : 'POST');
    if (!status) assert.equal(request.headers.get('content-type'), 'application/json');

    const data = status ? null : await request.json();
    if (path === '/api/v1/chat/completions' && data.stream === false) {
        assert.equal(request.headers.get('authorization'), 'Bearer local-test');
        assert.deepEqual(data.messages.at(-1), { role: 'user', content: guideQuestion });
        return Response.json({ choices: [{ message: { content: 'Guide reply.' } }] });
    }
    assert.equal(request.headers.get(video ? 'x-api-key' : 'authorization'),
        video ? 'local-branch' : 'Bearer local-branch');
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
            if (data.messages.at(-1).content === 'Cover letter help') return streamFormattedReply();
            if (data.messages.at(-1).content === 'Show a test card') return streamReply('4111 1111 1111 1111');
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
