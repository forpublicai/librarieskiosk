import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const [file, exit] = process.argv.slice(2);
const { errors, suites } = JSON.parse(readFileSync(file, 'utf8'));
const gate = 'gate rejects missing, wrong, forged and tampered credentials';
const assertion = 'forged kiosk cookie on /chat returned HTTP 200';

function collect(suite) {
    return [
        ...suite.specs.flatMap(spec => spec.tests.map(test => ({ title: spec.title, ...test }))),
        ...(suite.suites ?? []).flatMap(collect),
    ];
}
const tests = suites.flatMap(collect);
if (errors.length || !tests.length) {
    console.error(errors);
    process.exit(2);
}

if (basename(file) === 'planted.json') {
    const [test] = tests;
    const [result] = test.results;
    const message = stripVTControlCharacters(result?.error?.message ?? '');
    if (exit !== '1' || tests.length !== 1 || test.title !== gate || test.results.length !== 1 ||
        result.status !== 'failed' || result.errors.length !== 1 ||
        message.split('\n')[0] !== 'Error: ' + assertion ||
        !message.includes('Expected: 403\nReceived: 200')) {
        console.error('Expected only the forged-cookie assertion to fail. Got:', result?.status, message);
        process.exit(1);
    }
    console.log(`PASS planted fault caught by "${gate}": ${assertion}, expected 403`);
} else {
    let passed = 0;
    for (const test of tests) {
        const [result] = test.results;
        if (test.results.length === 1 && result.status === 'passed' && test.expectedStatus === 'passed') {
            console.log(`PASS ${test.title} (${result.duration}ms)`);
            passed++;
        } else {
            console.error(`FAIL ${test.title}: ${result?.status}`, result?.error?.message ?? '');
        }
    }
    if (exit !== '0' || passed !== tests.length || passed !== 23 || !tests.some(test => test.title === gate)) {
        console.error(`Expected 23 Chromium passes including the gate, got ${passed}`);
        process.exit(1);
    }
}
