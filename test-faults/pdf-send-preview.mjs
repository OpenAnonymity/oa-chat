import assert from 'node:assert/strict';
import { pdfFile } from '../test-browser/pdf-fixture.mjs';
import { openChat, providerLog, script, settled, startStack } from './stack.mjs';

const stack = await startStack();
try {
    const { page } = await openChat(stack.browser);
    await script([{ kind: 'ok', text: 'Fixture response.' }]);
    const file = pdfFile(['BT /F1 12 Tf 50 700 Td (Local document verification) Tj ET']);
    const prompt = 'What does this document say?';
    const draft = page.locator('#message-input');

    // Hold the actual PDF.js module load until the browser shows the prompt.
    const readStarted = page.waitForRequest('**/pdf.min.mjs', { timeout: 15000 });
    const resumeRead = Promise.withResolvers();
    await page.route('**/pdf.min.mjs', async route => {
        await resumeRead.promise;
        await route.continue();
    });
    await page.locator('#file-upload-input').setInputFiles({
        name: file.name, mimeType: file.type, buffer: Buffer.from(await file.arrayBuffer())
    });
    // Simulate slow new-chat storage as well as slow extraction. Both the PDF
    // chip and the text must leave the composer in the same frame as the echo.
    await page.evaluate(() => {
        const original = window.app.createSession.bind(window.app);
        const gate = Promise.withResolvers();
        window.resumePdfSession = gate.resolve;
        window.app.createSession = async (...args) => { await gate.promise; return original(...args); };
    });
    await draft.fill(prompt);
    await page.locator('#send-btn').click();
    const bubble = page.locator('.message-user').filter({ hasText: prompt });
    await bubble.waitFor();
    assert.equal(await draft.inputValue(), '');
    assert.equal(await draft.getAttribute('placeholder'), 'Preparing PDF…');
    assert.equal(await page.evaluate(() => window.app.uploadedFiles.length), 0);
    assert.equal(await page.evaluate(() => window.app.state.currentSessionId), null);
    await page.evaluate(() => window.resumePdfSession());
    await readStarted;
    assert.equal(await bubble.count(), 1);
    const row = bubble.locator('xpath=ancestor::*[@data-message-id][1]');
    const previewId = await row.getAttribute('data-message-id');
    assert.equal(await row.evaluate(el => el.inert), true);
    await page.evaluate(() => window.app.renderMessages());
    assert.equal(await bubble.count(), 1);
    assert.equal(await row.getAttribute('data-message-id'), previewId);
    assert.equal(await row.evaluate(el => el.inert), true);
    assert.equal((await providerLog()).length, 0);

    // Stop before acceptance: the preview disappears and the same draft can retry.
    await page.locator('#send-btn').click();
    await bubble.waitFor({ state: 'hidden' });
    assert.equal(await draft.inputValue(), prompt);
    assert.equal(await page.evaluate(() => window.app.uploadedFiles.length), 1);
    await page.locator('#send-btn').click();
    await bubble.waitFor();
    await draft.fill('Next question');
    resumeRead.resolve();
    await settled(page);
    assert.equal(await draft.inputValue(), 'Next question');
    const saved = await page.evaluate(() => window.chatDB.getSessionMessages(window.app.state.currentSessionId));
    const users = saved.filter(message => message.role === 'user');
    assert.equal(users.length, 1);
    assert.notEqual(users[0].id, previewId);
    assert.ok(users[0].files[0].pdfText.includes('Local document verification'));
    assert.equal(await bubble.count(), 1);
    assert.equal(await row.evaluate(el => el.inert), false);
    assert.equal(await row.getAttribute('data-message-id'), users[0].id);
    console.log('PASS prompt visible before PDF.js, Stop restores the draft, retry saves one extracted PDF turn');
} finally {
    await stack.stop();
}
