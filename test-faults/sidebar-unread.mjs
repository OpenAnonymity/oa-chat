import assert from 'node:assert/strict';
import { openChat, script, send, startStack } from './stack.mjs';

// Exercise a real background completion and the reduced-motion cascade in Chromium.
const model = 'google/gemini-3.8-flash';
const stack = await startStack();
try {
    const { page } = await openChat(stack.browser, { model });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const ok = { kind: 'ok', text: 'Finished the background response.' };
    await script([ok], { [model]: [
        { kind: 'http', status: 429, headers: { 'retry-after': '2' } },
        ok
    ] });
    await send(page, 'Exercise the unread response indicator.');
    await page.waitForFunction(() => window.app.isSessionStreaming(window.app.state.currentSessionId));
    const id = await page.evaluate(() => window.app.state.currentSessionId);
    await page.locator('#new-chat-btn').click();
    const row = page.locator(`.chat-session[data-session-id="${id}"]`);
    const dot = row.locator('.session-unread-dot');
    const title = row.locator('.session-title-input');
    await page.waitForFunction(id => document.querySelector(
        `.chat-session[data-session-id="${id}"]`)?.dataset.unread === 'true', id);
    assert.equal(await title.getAttribute('aria-description'), 'New response');
    assert.equal(await dot.evaluate(el => getComputedStyle(el).opacity), '1');

    async function assertHiddenWithoutMotion() {
        const style = await dot.evaluate(el => {
            const { opacity, transitionDuration } = getComputedStyle(el);
            return { opacity, transitionDuration };
        });
        assert.deepEqual(style, { opacity: '0', transitionDuration: '0s' });
    }
    await row.hover();
    await assertHiddenWithoutMotion();
    await page.mouse.move(0, 0);
    await title.focus();
    await assertHiddenWithoutMotion();
    await title.click();
    await page.waitForFunction(id => window.app.state.currentSessionId === id, id);
    assert.equal(await row.getAttribute('data-unread'), 'false');
    assert.equal(await title.getAttribute('aria-description'), null);
    console.log('PASS background completion, hover, keyboard focus, reduced motion and open-to-clear');
} finally {
    await stack.stop();
}
