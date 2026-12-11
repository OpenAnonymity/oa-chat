import assert from 'node:assert/strict';
import { openChat, script, send, settled, startStack } from './stack.mjs';

const stack = await startStack();
try {
    const { page } = await openChat(stack.browser);
    await page.setViewportSize({ width: 1540, height: 900 });
    const sentence = 'The 2001 reform abolished the mandatory deposit of postal savings and pension reserves.';
    await script([{ kind: 'ok', text: `- ${sentence}  \nThe next line has a [source](https://example.org).` }]);
    await send(page, 'Show a list.');
    await settled(page);
    const bullet = page.locator('.message-assistant li').filter({ hasText: sentence });
    await bullet.scrollIntoViewIfNeeded();
    const { start, margin, y } = await bullet.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el.firstChild);
        const rect = range.getClientRects()[0];
        const messages = el.closest('#messages-container');
        const margin = messages.getBoundingClientRect().right + 5;
        const y = rect.top + rect.height / 2;
        if (document.elementFromPoint(margin, y)?.id !== 'chat-area') throw new Error('Expected the chat margin');
        return { start: rect.left + 0.25, margin, y };
    });

    const ask = page.getByRole('button', { name: 'Ask', exact: true });
    const add = page.getByRole('button', { name: 'Add to chat', exact: true });
    async function selectToMargin() {
        await page.mouse.move(start, y);
        await page.mouse.down();
        await page.mouse.move(margin, y, { steps: 12 });
        await page.mouse.up();
        assert.equal(await page.evaluate(() => getSelection().toString().trim()), sentence);
        await ask.waitFor({ timeout: 3000 });
        await add.waitFor({ timeout: 3000 });
    }

    await selectToMargin();
    await script([{ kind: 'ok', text: 'Mock explanation.' }]);
    await ask.click();
    await page.locator('.quick-ask-answer').getByText('Mock explanation.', { exact: true }).waitFor();
    assert.ok((await page.locator('.quick-ask-user-bubble').innerText()).includes(sentence));
    await page.keyboard.press('Escape');

    await selectToMargin();
    await add.click();
    await page.getByRole('textbox', { name: 'Optional comment' }).press('Enter');
    await page.locator('.annotation-chip').press('Enter');
    assert.equal(await page.locator('.annotation-item-quote').innerText(), sentence);
    console.log('PASS Ask and Add to chat use the entire line after a release in the margin');
} finally {
    await stack.stop();
}
