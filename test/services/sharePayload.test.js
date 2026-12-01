import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBaseSharePayload } from '../../chat/services/sharePayload.js';

test('buildBaseSharePayload preserves safe memory retrieval failure metadata', () => {
    const payload = buildBaseSharePayload({
        title: 'Memory test',
        model: 'memory agent',
        createdAt: '2026-07-02T00:00:00.000Z',
        updatedAt: '2026-07-02T00:00:01.000Z'
    }, [{
        role: 'assistant',
        content: 'No added memory. Sending original prompt.',
        timestamp: '2026-07-02T00:00:01.000Z',
        model: 'memory agent',
        isLocalOnly: true,
        memoryRetrievalFailure: {
            kind: 'timeout',
            title: 'Timeout https://example.invalid?api_key=secret',
            detail: 'prompt=do not share',
            rawBody: '{"prompt":"do not share"}',
            url: 'https://example.invalid?api_key=secret'
        }
    }], {
        defaultBackendId: 'openrouter'
    });

    assert.equal(payload.session.inferenceBackend, 'openrouter');
    assert.deepEqual(payload.messages[0].memoryRetrievalFailure, {
        kind: 'timeout',
        title: 'Memory lookup took too long',
        detail: 'Check your connection and try again if you need memory context.'
    });
    assert.equal('rawBody' in payload.messages[0].memoryRetrievalFailure, false);
    assert.equal('url' in payload.messages[0].memoryRetrievalFailure, false);
});

test('buildBaseSharePayload normalizes pending memory approval for shared views', () => {
    const payload = buildBaseSharePayload({}, [{
        role: 'assistant',
        content: 'Memory context ready.',
        model: 'memory agent',
        ciPromptDraft: {
            status: 'pending',
            fullPrompt: 'context'
        },
        memoryApprovalPrompt: {
            status: 'pending'
        }
    }]);

    assert.deepEqual(payload.messages[0].memoryApprovalPrompt, { status: 'approved' });
});

test('buildBaseSharePayload serializes council response mode and config for shared imports', () => {
    const payload = buildBaseSharePayload({
        title: 'Shared council chat',
        model: 'OpenAI: GPT-5 Instant',
        responseMode: 'council',
        councilConfig: {
            enabled: true,
            members: ['OpenAI: GPT-5 Instant', 'Anthropic: Claude Sonnet'],
            synthesisModel: 'Google: Gemini Flash',
            outputMode: 'council',
            reviewEnabled: true
        }
    }, []);

    assert.equal(payload.session.responseMode, 'council');
    assert.deepEqual(payload.session.councilConfig, {
        enabled: true,
        members: ['OpenAI: GPT-5 Instant', 'Anthropic: Claude Sonnet'],
        synthesisModel: 'Google: Gemini Flash',
        outputMode: 'synthesis',
        reviewEnabled: true
    });
});

test('Council shares exclude lane credentials and wallet state', () => {
    const payload = buildBaseSharePayload({
        title: 'Private Council state',
        model: 'Primary',
        responseMode: 'council',
        councilConfig: {
            enabled: true,
            members: ['Primary', 'Secondary'],
            synthesisModel: 'Reviewer',
            outputMode: 'synthesis',
            reviewEnabled: true
        },
        councilAccess: {
            primary: { apiKey: 'lane-secret', apiKeyInfo: { key: 'lane-secret' } }
        },
        inferenceTickets: ['ticket-secret']
    }, []);

    const serialized = JSON.stringify(payload);
    assert.doesNotMatch(serialized, /lane-secret|ticket-secret/);
    assert.equal('councilAccess' in payload.session, false);
    assert.equal('inferenceTickets' in payload.session, false);
});

test('buildBaseSharePayload carries valid chart artifacts and drops anything else', () => {
    const spec = { chartType: 'bar', title: 'Spend', xLabels: ['a', 'b'], series: [{ name: 's', values: [1, 2] }] };
    const session = { title: 'Charts', model: 'm', createdAt: '2026-07-02T00:00:00.000Z', updatedAt: '2026-07-02T00:00:01.000Z' };
    const payload = buildBaseSharePayload(session, [
        { role: 'assistant', content: 'Here', timestamp: 't', model: 'm',
            artifacts: [{ version: 1, type: 'html', source: '<script>' }, { version: 1, type: 'chart', spec, toolCallId: 'call_1', extra: 'x' }] },
        { role: 'assistant', content: 'None', timestamp: 't', model: 'm', artifacts: [{ version: 1, type: 'chart', spec: { ...spec, chartType: 'nope' } }] },
        { role: 'assistant', content: 'Plain', timestamp: 't', model: 'm' }
    ]);
    assert.deepEqual(payload.messages[0].artifacts, [{ version: 1, type: 'chart', spec, toolCallId: 'call_1' }]);
    assert.equal('artifacts' in payload.messages[1], false);
    assert.equal('artifacts' in payload.messages[2], false);
});

test('shares keep original PDF bytes and omit the local text cache', () => {
    const file = { name: 'report.pdf', type: 'application/pdf', dataUrl: 'data:application/pdf;base64,YQ==', pdfText: 'cache' };
    const payload = buildBaseSharePayload({}, [{ role: 'user', files: [file] }]);
    assert.equal(payload.messages[0].files[0].dataUrl, file.dataUrl);
    assert.equal('pdfText' in payload.messages[0].files[0], false);
    assert.equal(file.pdfText, 'cache');
});
