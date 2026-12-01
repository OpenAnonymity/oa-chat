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
    const preparing = page.locator('#messages-container .pdf-preparation-indicator');
    await preparing.waitFor();
    const initialLabel = await preparing.locator('.pending-response-label').innerText();
    assert.equal(initialLabel, 'Requesting ephemeral key');
    assert.ok((await preparing.boundingBox()).y >= (await bubble.boundingBox()).y + (await bubble.boundingBox()).height);
    assert.equal(await draft.getAttribute('placeholder'), 'Waiting for response...');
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
    assert.equal(await preparing.count(), 1);
    assert.equal((await providerLog()).length, 0);

    // Stop before acceptance: the preview disappears and the same draft can retry.
    await page.locator('#send-btn').click();
    await bubble.waitFor({ state: 'hidden' });
    assert.equal(await preparing.count(), 0);
    assert.equal(await draft.inputValue(), prompt);
    assert.equal(await page.evaluate(() => window.app.uploadedFiles.length), 1);
    await page.locator('#send-btn').click();
    await bubble.waitFor();
    await page.evaluate(() => {
        const app = window.app;
        const prepare = app.ensureMessageFileMetadata.bind(app);
        const acquire = app.acquireAndSetAccess.bind(app);
        const metadataGate = Promise.withResolvers();
        const keyGate = Promise.withResolvers();
        window.resumePdfMetadata = metadataGate.resolve;
        window.resumeKey = keyGate.resolve;
        app.ensureMessageFileMetadata = async (...args) => {
            window.pdfMetadataStarted = true;
            await metadataGate.promise;
            return prepare(...args);
        };
        app.acquireAndSetAccess = async (...args) => {
            await keyGate.promise;
            return acquire(...args);
        };
    });
    await draft.fill('Next question');
    resumeRead.resolve();
    await page.waitForFunction(() => window.pdfMetadataStarted);
    await page.evaluate(() => window.app.renderMessages());
    assert.equal(await preparing.count(), 1);
    assert.equal(await page.locator('.typing-indicator').count(), 0);
    const statusTop = (await preparing.boundingBox()).y;
    await page.evaluate(() => window.resumePdfMetadata());
    const requesting = page.locator('.typing-indicator[data-phase="requesting-key"]');
    await requesting.waitFor();
    assert.equal(await preparing.count(), 0);
    assert.equal(await requesting.count(), 1);
    assert.equal(await requesting.locator('.pending-response-label').innerText(), initialLabel);
    assert.ok(Math.abs((await requesting.boundingBox()).y - statusTop) < 8, 'reply status shifted during handoff');
    await page.evaluate(() => window.resumeKey());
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
    // Stop after acceptance also clears progress immediately, even if a local
    // conversion has to finish before the send can unwind.
    await page.evaluate(() => {
        const prepare = window.app.ensureMessageFileMetadata.bind(window.app);
        const gate = Promise.withResolvers();
        window.resumeStoppedConversion = gate.resolve;
        window.app.ensureMessageFileMetadata = async (...args) => {
            window.stoppableConversionStarted = true;
            await gate.promise;
            return prepare(...args);
        };
    });
    await page.locator('#file-upload-input').setInputFiles({
        name: file.name, mimeType: file.type, buffer: Buffer.from(await file.arrayBuffer())
    });
    await page.locator('#send-btn').click();
    await page.waitForFunction(() => window.stoppableConversionStarted);
    await preparing.waitFor();
    assert.equal(await preparing.locator('.pending-response-label').innerText(), 'Waiting for response');
    await page.locator('#send-btn').click();
    await preparing.waitFor({ state: 'hidden' });
    await page.evaluate(() => window.resumeStoppedConversion());
    await settled(page);
    // Reopen the chat so the PDF hint must come from saved history. Block
    // IndexedDB reads to check that a plain-text follow-up still paints first.
    await page.reload();
    await bubble.waitFor();
    await page.waitForFunction(() => window.chatInputReady && window.app?.state?.models?.length > 0);
    await page.evaluate(() => {
        window.app.signInPolicy = { ...window.app.signInPolicy, required: false };
        window.app.accountModal?.close?.();
        const db = window.chatDB;
        const read = db.getSessionMessages.bind(db);
        const gate = Promise.withResolvers();
        window.releaseHistory = gate.resolve;
        db.getSessionMessages = async (...args) => {
            window.historyReadStarted = true;
            await gate.promise;
            return read(...args);
        };
    });
    const followUp = 'What did the saved document say?';
    await script([{ kind: 'ok', text: 'Local document verification.' }]);
    await draft.fill(followUp);
    await page.locator('#send-btn').click();
    const followUpBubble = page.locator('.message-user').filter({ hasText: followUp });
    await followUpBubble.waitFor();
    await page.waitForFunction(() => window.historyReadStarted);
    assert.equal(await draft.inputValue(), '');
    assert.equal(await preparing.count(), 1);
    assert.equal((await providerLog()).length, 0);
    const request = page.waitForRequest(req => req.url().includes('/chat/completions') && req.postData()?.includes(followUp));
    await page.evaluate(() => window.releaseHistory());
    const messages = (await request).postDataJSON().messages;
    assert.ok(messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('Local document verification')));
    await settled(page);
    assert.equal(await followUpBubble.count(), 1);
    const followUpRows = await page.evaluate(async text =>
        (await window.chatDB.getSessionMessages(window.app.state.currentSessionId)).filter(m => m.content === text), followUp);
    assert.equal(followUpRows.length, 1);
    assert.ok(!followUpRows[0].files?.length);
    // Exercise a real context-size rejection after the optimistic echo.
    await page.evaluate(() => {
        const app = window.app;
        const models = app.getModelsForSession.bind(app);
        app.getModelsForSession = (...args) => models(...args).map(model => ({ ...model, context_length: 1 }));
    });
    await script([{ kind: 'ok', text: 'Unexpected request' }]);
    const rejectedText = 'Another follow-up about this document';
    await draft.fill(rejectedText);
    await page.locator('#send-btn').click();
    await page.getByText(/estimated text size exceeds the model’s context limit/).first().waitFor();
    assert.equal(await draft.inputValue(), rejectedText);
    await page.locator('.message-user').filter({ hasText: rejectedText }).waitFor({ state: 'hidden' });
    assert.equal((await providerLog()).length, 0);
    console.log('PASS PDF uploads and follow-ups echo before preparation, preserve document context and restore rejected drafts');
} finally {
    await stack.stop();
}
