import assert from 'node:assert/strict';
import { openChat, script, send, settled, startStack } from './stack.mjs';

const stack = await startStack();
try {
    const { page } = await openChat(stack.browser);
    const quote = 'A passage to annotate.';
    await script([{ kind: 'ok', text: quote }]);
    await send(page, 'Give me a passage.');
    await settled(page);
    const message = page.locator('.message-assistant .message-content p').filter({ hasText: quote }).first();
    const chip = page.locator('.annotation-chip');
    async function annotate(comment) {
        await message.scrollIntoViewIfNeeded();
        const bounds = await message.evaluate(el => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const rect = range.getBoundingClientRect();
            return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
        });
        await page.mouse.move(bounds.left, bounds.y);
        await page.mouse.down();
        await page.mouse.move(bounds.right, bounds.y, { steps: 12 });
        await page.mouse.up();
        await page.locator('.quick-ask-add-btn').click();
        const input = page.getByRole('textbox', { name: 'Optional comment' });
        await input.fill(comment);
        await input.press('Enter');
        await chip.waitFor();
    }
    await annotate('Discard this');
    await chip.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Remove annotation 1');
    await page.keyboard.press('Enter');
    await chip.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#send-btn').isDisabled(), true);

    await annotate('Initial comment');
    await page.locator('.annotation-mark').press('Enter');
    const field = page.getByRole('textbox', { name: 'Optional comment' });
    await field.fill('Keep this comment');
    await field.press('Enter');
    await page.evaluate(() => window.app.renderMessages());
    assert.equal(await page.locator('.annotation-mark').count(), 1);
    await page.locator('#message-input').fill('Explain this');
    await script([{ kind: 'ok', text: 'Here is the explanation.' }]);
    await page.locator('#send-btn').click();
    const { saved } = await settled(page);
    assert.deepEqual(saved.filter(m => m.role === 'user').map(m => m.content),
        ['Give me a passage.', '> A passage to annotate.\n\nKeep this comment\n\nExplain this']);
    assert.equal(await chip.isVisible(), false);
    console.log('PASS annotation creation, keyboard review/removal, edit, re-render and accepted send');
} finally {
    await stack.stop();
}
