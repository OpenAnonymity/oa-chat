import test from 'node:test';
import { buildAnnotatedMessage } from '../../chat/domain/quickAsk.js';
import assert from 'node:assert/strict';
import {
    getMessageTextContent,
    isImageModel,
    processMessagesForApi
} from '../../chat/domain/messageContent.js';

test('getMessageTextContent normalizes string, array, and object content', () => {
    assert.equal(getMessageTextContent('hello'), 'hello');
    assert.equal(getMessageTextContent([{ text: 'hello' }, { content: ' world' }, { type: 'image' }]), 'hello world');
    assert.equal(getMessageTextContent({ text: 'object text' }), 'object text');
    assert.equal(getMessageTextContent(null), '');
});

test('processMessagesForApi removes local-only rows and keeps assistant image fallback text', () => {
    const result = processMessagesForApi([
        { role: 'assistant', content: 'hidden', isLocalOnly: true },
        { role: 'assistant', content: '', images: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } }] }
    ], 'openai/gpt-5.2-chat');

    assert.deepEqual(result, [
        { role: 'assistant', content: '[Generated image]' }
    ]);
});

test('processMessagesForApi attaches prior image-model outputs to the final non-image user turn', () => {
    const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } };
    const result = processMessagesForApi([
        { role: 'user', content: 'make an image' },
        { role: 'assistant', content: '', model: 'openai/image-model', images: [image] },
        { role: 'user', content: 'describe it' }
    ], 'openai/gpt-5.2-chat');

    assert.equal(result[2].role, 'user');
    assert.deepEqual(result[2].content, [
        { type: 'text', text: 'describe it' },
        image
    ]);
});

test('processMessagesForApi skips image-output attachment for image models', () => {
    const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } };
    const result = processMessagesForApi([
        { role: 'assistant', content: '', model: 'openai/image-model', images: [image] },
        { role: 'user', content: 'vary it' }
    ], 'openai/image-model');

    assert.deepEqual(result[1], { role: 'user', content: 'vary it' });
});

test('processMessagesForApi applies memory override to only the last user message', () => {
    const result = processMessagesForApi([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'second' }
    ], 'openai/gpt-5.2-chat', { apiOverrideContent: 'second with approved memory' });

    assert.deepEqual(result.map(message => message.content), [
        'first',
        'ok',
        'second with approved memory'
    ]);
});

test('processMessagesForApi keeps original prompt when memory override is absent', () => {
    const result = processMessagesForApi([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'second' }
    ], 'openai/gpt-5.2-chat', { apiOverrideContent: '' });

    assert.deepEqual(result.map(message => message.content), [
        'first',
        'ok',
        'second'
    ]);
});

test('processMessagesForApi converts uploaded text, image, and generic files', () => {
    const result = processMessagesForApi([
        {
            role: 'user',
            content: 'read these',
            files: [
                {
                    name: 'note.txt',
                    detectedType: 'text',
                    type: 'text/plain',
                    dataUrl: 'data:text/plain;base64,aGVsbG8='
                },
                {
                    name: 'photo.png',
                    detectedType: 'image',
                    type: 'image/png',
                    dataUrl: 'data:image/png;base64,abc'
                },
                {
                    name: 'paper.pdf',
                    detectedType: 'pdf',
                    type: 'application/pdf',
                    dataUrl: 'data:application/pdf;base64,xyz'
                },
                {
                    name: 'brief.docx',
                    detectedType: 'docx',
                    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                    dataUrl: 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,ignored',
                    extractedText: 'DOCX body text'
                }
            ]
        }
    ], 'openai/gpt-5.2-chat');

    assert.deepEqual(result, [
        {
            role: 'user',
            content: [
                { type: 'text', text: 'read these\n\n--- File: note.txt ---\nhello\n\n--- File: brief.docx ---\nDOCX body text' },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } },
                { type: 'file', file: { filename: 'paper.pdf', file_data: 'data:application/pdf;base64,xyz' } }
            ]
        }
    ]);
});

test('isImageModel follows existing image substring policy', () => {
    assert.equal(isImageModel('openai/image-model'), true);
    assert.equal(isImageModel('openai/gpt-5.2-chat'), false);
});

test('PDF projection follows the current question, including inline questions, independently of memory', () => {
    const pdf = { name: 'chart.pdf', detectedType: 'pdf', dataUrl: 'data:application/pdf;base64,eA==', pdfText: 'A document mentions graphs.' };
    const first = { role: 'user', content: 'Read this.', files: [pdf] };
    const send = (content, options) => processMessagesForApi([first, { role: 'user', content }], 'model', options)[0].content;
    assert.match(send('Summarize in a table.', { apiOverrideContent: 'chart' }), /A document mentions graphs/);
    assert.equal(send('What is the value in Table 2?')[1].file.file_data, pdf.dataUrl);
    assert.equal(send('How are the columns arranged?')[1].file.file_data, pdf.dataUrl);
    assert.equal(send('Read this.', { pdfQuestion: 'Explain figure 3.' })[1].file.file_data, pdf.dataUrl);
    assert.match(send('What is the conclusion?'), /End of file/);
    const history = [first, { role: 'user', content: 'Explain the graph' }, { role: 'user', content: 'Why?' }];
    assert.equal(processMessagesForApi(history, 'model')[0].content[1].file.file_data, pdf.dataUrl);
});

test('only the active annotated request numbers its notes, including in multimodal turns', () => {
    const { content, layout } = buildAnnotatedMessage([
        { quote: 'Subsistence', comment: 'Does income include it?' },
        { quote: 'Surplus', comment: 'Is the share constant?' }
    ], 'Explain both.');
    const user = { role: 'user', content, annotationLayout: layout,
        annotationSources: [{ messageId: 'private-local-source' }],
        files: [{ type: 'image/png', dataUrl: 'data:image/png;base64,AA==' }] };
    const request = (messages, options) => processMessagesForApi(messages, 'model', options);
    const [text, image] = request([user])[0].content;
    assert.match(text.text, /immediately after the punctuation of the sentence/);
    assert.match(text.text, /Annotation 1:\n> Subsistence\n\nDoes income include it\?/);
    assert.match(text.text, /Annotation 2:\n> Surplus\n\nIs the share constant\?\n\nExplain both\.$/);
    assert.equal(text.text.includes('private-local-source'), false);
    assert.equal(image.type, 'image_url');
    assert.equal(user.content, content);
    const history = request([user, { role: 'assistant', content: 'Answer.' }, { role: 'user', content: 'Next' }]);
    assert.equal(history[0].content[0].text, content);
    assert.equal(history.at(-1).content, 'Next');
    assert.equal(request([user], { includeAnnotationInstructions: false })[0].content[0].text, content);
    assert.equal(request([user], { apiOverrideContent: 'Edited and redacted' })[0].content[0].text, 'Edited and redacted');
    assert.equal(request([user], { apiOverrideContent: 'Memory\n' + content })[0].content[0].text, 'Memory\n' + text.text);
    assert.equal(request([{ ...user, annotationLayout: [[9999, 0]] }])[0].content[0].text, content);
});
