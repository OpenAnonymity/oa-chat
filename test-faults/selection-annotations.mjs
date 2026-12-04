import assert from 'node:assert/strict';
import { openChat, script, send, settled, startStack } from './stack.mjs';

const stack = await startStack();
try {
    const { page } = await openChat(stack.browser);
    const quote = 'Bond prices rise as yields fall.';
    const secondQuote = 'Another passage.';
    const paragraphs = Array(35).fill('A paragraph for scrolling.').join('\n\n');
    await script([{ kind: 'ok', text: [paragraphs, quote, secondQuote, paragraphs].join('\n\n') }]);
    await send(page, 'Give me a passage.');
    await settled(page);
    // Exercise the native mouse gestures on the final paragraph. A paragraph
    // selection in Chromium can end outside the reply, past its action row.
    const lastParagraph = page.locator('.message-assistant .message-content p').last();
    await lastParagraph.scrollIntoViewIfNeeded();
    const point = await lastParagraph.evaluate(p => {
        const range = document.createRange();
        range.setStart(p.firstChild, 3);
        range.setEnd(p.firstChild, 4);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    for (const [clickCount, expected] of [[2, 'paragraph'], [3, 'A paragraph for scrolling.']]) {
        await page.mouse.click(point.x, point.y, { clickCount });
        await page.getByRole('button', { name: 'Ask', exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.app.chatArea.quickAsk.selectionRange.toString().trim()), expected);
        await page.keyboard.press('Escape');
    }
    const richSelection = await lastParagraph.evaluate(p => {
        const br = document.createElement('br');
        const extra = document.createTextNode('Second line.');
        p.append(br, extra);
        const range = document.createRange();
        range.setStart(p.firstChild, 0);
        const content = p.closest('.message-content');
        range.setEndAfter(content);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const data = window.app.chatArea.getAssistantSelectionData();
        const result = data && content.contains(data.quoteRange.endContainer) && data.sourceText.includes('Second line.');
        selection.removeAllRanges();
        br.remove();
        extra.remove();
        return result;
    });
    assert.equal(richSelection, true);
    const message = page.locator('.message-assistant .message-content p').filter({ hasText: quote }).first();
    const chip = page.locator('.annotation-chip');
    async function annotate(comment, source = message, checkScrolling = false, finish = 'enter') {
        await source.scrollIntoViewIfNeeded();
        // A reveal may still be gliding; measure only once the chat is still.
        await page.waitForFunction(() => new Promise(resolve => {
            const area = document.getElementById('chat-area');
            const start = area.scrollTop;
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(area.scrollTop === start)));
        }));
        const bounds = await source.evaluate(el => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const rect = range.getBoundingClientRect();
            return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
        });
        await page.mouse.move(bounds.left, bounds.y);
        await page.mouse.down();
        await page.mouse.move(bounds.right, bounds.y, { steps: 12 });
        await page.mouse.up();
        const add = page.locator('.quick-ask-add-btn');
        const scroller = page.locator('#chat-area');
        if (checkScrolling) {
            await add.waitFor();
            const initial = await scroller.evaluate(el => el.scrollTop);
            const before = await add.boundingBox();
            await scroller.evaluate(el => el.scrollBy(0, 32));
            await page.waitForFunction(y => Math.abs(document.querySelector('.quick-ask-add-btn').getBoundingClientRect().y - y + 32) < 2, before.y);
            await scroller.evaluate(el => el.scrollTo(0, 0));
            await add.waitFor({ state: 'hidden' });
            await scroller.evaluate((el, y) => el.scrollTo(0, y), initial);
            await add.waitFor();
        }
        await add.click();
        const input = page.getByRole('textbox', { name: 'Optional comment' });
        await input.fill(comment);
        if (await page.evaluate(() => !window.Highlight)) {
            const mark = page.locator('.annotation-source-overlay span').first();
            assert.ok(await mark.isVisible());
            assert.equal(await input.evaluate(el => document.activeElement === el), true);
        }
        if (checkScrolling) {
            await input.press('Shift+Enter');
            await input.pressSequentially('Second line');
            // A send can finish clearing an older draft while this editor is open.
            await page.evaluate(() => {
                const area = window.app.chatArea;
                area.clearComposerAnnotations(area.getComposerAnnotations().ids);
            });
            assert.equal(await input.evaluate(el => el.scrollHeight <= el.clientHeight + 1), true);
            await scroller.evaluate(el => el.scrollBy(0, 48));
            // A draft highlight must outlast the three-second navigation highlight.
            await page.waitForTimeout(3100);
            assert.equal(await input.inputValue(), comment + '\nSecond line');
            assert.deepEqual(await highlightedQuote(), [quote]);
            assert.equal(await page.locator('#send-btn').isDisabled(), true);
            await page.getByRole('button', { name: 'Save annotation' }).click();
            assert.equal(await page.locator('#send-btn').isEnabled(), true);
            await chip.click();
            assert.equal(await page.locator('.annotation-item-comment').innerText(), comment + '\nSecond line');
            await page.keyboard.press('Escape');
        } else if (finish === 'outside') {
            // Clicking away keeps a typed comment instead of discarding it.
            await page.locator('#message-input').click();
        } else if (finish === 'rerender') {
            // A background re-render reopens the editor with the typing intact.
            await page.evaluate(() => window.app.renderMessages());
            await page.waitForFunction(text => document.querySelector('.annotation-field-input')?.value === text, comment);
            assert.equal(await page.locator('.annotation-field').getAttribute('data-state'), 'open');
            assert.deepEqual(await highlightedQuote(), [quote]);
            await input.press('Enter');
        } else {
            await input.press('Enter');
        }
        await chip.waitFor();
    }
    async function highlightedQuote() {
        return page.evaluate(() => [...(CSS.highlights.get('oa-annotation-active') || [])].map(r => r.toString()));
    }
    await annotate('Previously submitted draft');
    await annotate('A longer comment that wraps across several lines while the original passage stays selected.', message, true);
    assert.deepEqual(await highlightedQuote(), []);
    const composer = page.locator('#message-input');
    await composer.fill('Keep my draft');
    const removeDraft = page.getByRole('button', { name: 'Remove draft annotation' });
    await page.mouse.move(1, 1);
    await removeDraft.waitFor({ state: 'hidden' });
    const chipAppearance = () => chip.evaluate(el => ({
        width: el.parentElement.getBoundingClientRect().width,
        background: getComputedStyle(el).backgroundColor
    }));
    const idleChip = await chipAppearance();
    await chip.hover();
    const preview = page.getByRole('dialog', { name: 'Annotations', exact: true });
    await preview.waitFor();
    assert.equal(await preview.locator('.annotation-item-quote').innerText(), quote);
    assert.equal(await composer.evaluate(el => document.activeElement === el), true);
    assert.deepEqual(await highlightedQuote(), []);
    await preview.locator('.annotation-edit').hover();
    await page.waitForTimeout(350);
    assert.equal(await chip.getAttribute('aria-expanded'), 'true');
    await page.mouse.move(1, 1);
    await preview.waitFor({ state: 'hidden' });
    await chip.hover();
    await chip.click();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(350);
    assert.equal(await chip.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });
    await chip.hover();
    assert.deepEqual(await chipAppearance(), idleChip);
    await removeDraft.hover();
    assert.equal((await removeDraft.locator('svg').boundingBox()).width, 14);
    await page.mouse.move(1, 1);
    await removeDraft.waitFor({ state: 'hidden' });
    await chip.focus();
    await page.keyboard.press('Tab');
    assert.equal(await removeDraft.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Enter');
    await chip.waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), 'Keep my draft');
    assert.equal(await composer.evaluate(el => document.activeElement === el), true);
    await composer.fill('');
    await page.evaluate(() => { window.savedHighlight = window.Highlight; window.Highlight = undefined; });
    await annotate('Discard from the list');
    assert.equal(await page.locator('.annotation-source-overlay').count(), 0);
    await page.evaluate(() => { window.Highlight = window.savedHighlight; delete window.savedHighlight; });
    // Opening the chip never moves the chat; the note reveals its passage.
    await chip.press('Enter');
    assert.deepEqual(await highlightedQuote(), []);
    await page.locator('.annotation-item-body').first().press('Enter');
    assert.deepEqual(await highlightedQuote(), [quote]);
    await page.getByRole('button', { name: 'Remove annotation 1' }).press('Enter');
    await chip.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#send-btn').isDisabled(), true);

    await annotate('Kept by clicking away', message, false, 'outside');
    await chip.press('Enter');
    assert.equal(await page.locator('.annotation-item-comment').innerText(), 'Kept by clicking away');
    await page.getByRole('button', { name: 'Remove annotation 1' }).press('Enter');
    await chip.waitFor({ state: 'hidden' });
    await annotate('Survives a re-render', message, false, 'rerender');
    await chip.press('Enter');
    assert.equal(await page.locator('.annotation-item-comment').innerText(), 'Survives a re-render');
    await page.getByRole('button', { name: 'Remove annotation 1' }).press('Enter');
    await chip.waitFor({ state: 'hidden' });

    await annotate('Initial comment');
    await annotate('Second note', page.locator('.message-assistant .message-content p').filter({ hasText: secondQuote }).first());
    await chip.press('Enter');
    assert.deepEqual(await highlightedQuote(), []);
    assert.equal(await page.getByRole('button', { name: 'Remove draft annotation' }).count(), 0);
    await page.locator('.annotation-item-body').nth(1).press('Enter');
    assert.deepEqual(await highlightedQuote(), [secondQuote]);
    await page.getByRole('button', { name: 'Remove annotation 2' }).press('Enter');
    await page.keyboard.press('Escape');
    await chip.press('Enter');
    await page.getByRole('button', { name: 'Edit annotation 1' }).press('Enter');
    const field = page.getByRole('textbox', { name: 'Optional comment' });
    await field.fill('Keep this comment');
    await field.press('Enter');
    await page.evaluate(() => window.app.renderMessages());
    assert.equal(await page.locator('.annotation-mark').count(), 0);
    assert.deepEqual(await highlightedQuote(), []);
    await page.locator('#message-input').fill('Explain this');
    await script([{ kind: 'ok', text: quote + '\n\nHere is the explanation.[Annotation 1]' }]);
    await page.locator('#send-btn').click();
    const { saved } = await settled(page);
    assert.deepEqual(saved.filter(m => m.role === 'user').map(m => m.content),
        ['Give me a passage.', '> ' + quote + '\n\nKeep this comment\n\nExplain this']);
    assert.equal(await chip.isVisible(), false);
    async function checkSentTurn(typed) {
        const details = page.locator('.sent-annotations').last();
        const row = details.locator('xpath=ancestor::*[@data-message-id][1]');
        assert.equal((await details.locator('summary').innerText()).trim(), '1 annotation');
        assert.equal(await row.locator('.message-user').count(), typed ? 1 : 0);
        if (typed) assert.equal((await row.locator('.message-user').innerText()).trim(), typed);
        await page.getByRole('link', { name: 'Annotation 1', exact: true }).last().press('Enter');
        assert.equal(await details.getAttribute('open'), '');
        await page.waitForFunction(id => document.activeElement.id === id,
            await details.locator('li').getAttribute('id'), { timeout: 3000 });
        assert.equal((await details.locator('blockquote').innerText()).trim(), quote);
        assert.deepEqual(await highlightedQuote(), [quote]);
        return details;
    }
    const first = await checkSentTurn('Explain this');
    assert.equal(await first.locator('li p').innerText(), 'Keep this comment');
    const crossesTurns = await message.evaluate(start => {
        const range = document.createRange();
        range.setStart(start.firstChild, 0);
        range.setEndAfter(document.querySelector('.sent-annotations'));
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const eligible = Boolean(window.app.chatArea.getAssistantSelectionData());
        selection.removeAllRanges();
        return eligible;
    });
    assert.equal(crossesTurns, false);
    await annotate('Only the annotation');
    await script([{ kind: 'ok', text: quote + '\n\nHere is another thought.[Annotation 1]' }]);
    await page.locator('#send-btn').click();
    await settled(page);
    await checkSentTurn('');
    await page.reload();
    const restored = await checkSentTurn('');
    await page.waitForFunction(() => !CSS.highlights.has('oa-annotation-active'));
    await restored.locator('.sent-annotation-source').press('Enter');
    assert.deepEqual(await highlightedQuote(), [quote]);
    await annotate('Draft for a changed reply');
    await message.evaluate(p => { p.textContent = 'A different response.'; });
    // A draft whose passage is gone explains itself, like a sent note.
    await chip.press('Enter');
    await page.locator('.annotation-item-body').first().press('Enter');
    await page.locator('#app-toast').filter({ hasText: 'The original passage is no longer available.' }).waitFor();
    assert.deepEqual(await highlightedQuote(), []);
    await page.getByRole('button', { name: 'Remove annotation 1' }).press('Enter');
    await chip.waitFor({ state: 'hidden' });
    await restored.locator('.sent-annotation-source').press('Enter');
    assert.deepEqual(await highlightedQuote(), []);
    await page.reload();
    await annotate('Explain');
    await annotate('How do capacity payments work?', page.locator('.message-assistant p').filter({ hasText: secondQuote }).first());
    await annotate('Storage constraints', page.locator('.message-assistant p').filter({ hasText: 'A paragraph for scrolling.' }).first());
    const nextPrompt = () => page.waitForRequest(req => req.method() === 'POST'
        && new URL(req.url()).pathname.endsWith('/chat/completions')).then(req => req.postDataJSON().messages.at(-1).content);
    const sentPrompt = nextPrompt();
    await script([{kind: 'ok', text: '## Storage constraints [Annotation 2]\n\nYes, the contract pays for availability.[Annotation 2] The next sentence gives context.\n\n- The price goes up.[Annotation 1] It can later fall.\n\nA separate conclusion.[Annotation 1][Annotation 99] Example: `[Annotation 3]`.'}]);
    await page.locator('#send-btn').click();
    await settled(page);
    const numbered = await sentPrompt;
    assert.ok(numbered.includes('Annotation 2:\n> ' + secondQuote + '\n\nHow do capacity payments work?'));
    for (const reload of [false, true]) {
        if (reload) await page.reload();
        const answer = page.locator('.message-assistant .message-content').last();
        await answer.locator('li .sent-annotation-ref[aria-label="Annotation 1"]').waitFor();
        const second = answer.getByRole('link', { name: 'Annotation 2' });
        assert.deepEqual(await second.evaluate(a => [a.previousSibling.textContent, a.nextSibling.textContent]),
            ['Yes, the contract pays for availability.', ' The next sentence gives context.']);
        assert.equal((await answer.locator('h2').innerText()).trim(), 'Storage constraints');
        assert.equal(await answer.locator('code').innerText(), '[Annotation 3]');
        assert.ok(!(await answer.innerText()).includes('[Annotation 99]'));
        assert.equal(await answer.locator('.sent-annotation-ref').count(), 2);
        assert.equal(await answer.locator('p:last-child .sent-annotation-ref').count(), 0);
    }
    await script([{ kind: 'ok', text: 'A revised answer.[Annotation 3] More detail.' }]);
    const retryPrompt = nextPrompt();
    await page.locator('.regenerate-message-btn').last().click();
    await settled(page);
    assert.equal(await retryPrompt, numbered);
    const revised = page.locator('.message-assistant .message-content').last();
    await revised.getByRole('link', { name: 'Annotation 3' }).waitFor();
    assert.equal(await revised.locator('.sent-annotation-ref').count(), 1);
    console.log('PASS persistent edit highlight, draft review, model-placed sentence links, omitted notes and reload');
} finally {
    await stack.stop();
}
