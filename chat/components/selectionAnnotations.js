// "Add to chat" annotations: quotes of response text, each with an optional
// comment, that travel with the next message.
//
// Pressing Add to chat turns the selection into a comment field anchored to
// it. Enter adds the selected passage to a reviewable
// annotation chip in the composer. An accepted send clears the notes it used.
//
// Annotations are kept per conversation, in memory for this tab. A re-render
// re-finds each quote by its text (nearest its old offset); a quote that is
// gone keeps its chip entry.

import { annotationIcon } from './sentAnnotations.js';
import { locateTextSpan } from '../domain/quickAsk.js';

const ACTIVE_HIGHLIGHT = 'oa-annotation-active';

const CHECK_ICON = '<svg fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" width="16" height="16" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="m5 12 4.5 4.5L19 7"/></svg>';

const CLOSE_ICON = '<path stroke-linecap="round" d="m6 6 12 12M18 6 6 18"/>';
const PENCIL_ICON = '<path stroke-linecap="round" stroke-linejoin="round" d="m15 5 4 4M3.5 20.5l4.9-1.1L20 7.8a2.8 2.8 0 0 0-4-4L4.5 15.4z"/>';
const TRASH_ICON = '<path stroke-linecap="round" stroke-linejoin="round" d="M3.5 6.5h17M9 6.5V5a3 3 0 0 1 6 0v1.5m-9.5 0 .9 12.8a2 2 0 0 0 2 1.7h7.2a2 2 0 0 0 2-1.7l.9-12.8M10 10v7m4-7v7"/>';

function iconButton(className, label, path, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = `<svg fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" width="16" height="16" aria-hidden="true">${path}</svg>`;
    button.addEventListener('click', onClick);
    return button;
}

function closestElement(node) {
    if (!node) return null;
    return node.nodeType === 1 ? node : node.parentElement || null;
}

function isLive(range) {
    return Boolean(range && !range.collapsed && range.startContainer?.isConnected && range.endContainer?.isConnected);
}

function textNodesOf(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
    return nodes;
}

export default class SelectionAnnotations {
    constructor(app) {
        this.app = app;
        this.bySession = new Map();
        this.nextId = 1;
        this.editing = null;
        this.field = null;
        this.fieldInput = null;
        this.chipRow = null;
        this.list = null;
        this.listPreview = false;
        this.previewCloseTimer = null;
        this.highlightTimer = null;
        this.editHighlightOverlay = null;
        this.nativeRange = null;
        this.resume = null;
        this.listenersBound = false;
    }

    // ---- state -----------------------------------------------------------

    currentSessionId() {
        return this.app.getCurrentSession?.()?.id || '';
    }

    notes(sessionId = this.currentSessionId()) {
        return (sessionId && this.bySession.get(sessionId)) || [];
    }

    hasAny() {
        return this.notes().length > 0;
    }

    // What the send path needs: the annotations in order and their ids, so
    // only the ones that were sent are cleared once the send is accepted.
    forSend() {
        const notes = this.notes();
        return {
            ids: notes.map(note => note.id),
            sources: notes.map(note => {
                if (note.complete === false) return null;
                // Streaming or a re-render may have shifted text before the note.
                this.findRange(note);
                return { messageId: note.messageId, laneId: note.laneId, offset: note.offset, length: note.text.length };
            }),
            annotations: notes.map(note => ({ quote: note.quote, comment: note.comment }))
        };
    }

    clear(ids, sessionId = this.currentSessionId()) {
        if (this.resume?.note.sessionId === sessionId && (!ids || ids.includes(this.resume.note.id))) this.resume = null;
        if (this.editing?.note.sessionId === sessionId && (!ids || ids.includes(this.editing.note.id))) this.closeField();
        const notes = this.bySession.get(sessionId);
        if (!notes?.length) return;
        const remove = new Set(ids || notes.map(note => note.id));
        if (!this.editing && sessionId === this.currentSessionId()) this.clearHighlight();
        const kept = notes.filter(note => !remove.has(note.id));
        if (kept.length) this.bySession.set(sessionId, kept);
        else this.bySession.delete(sessionId);
        if (sessionId === this.currentSessionId()) this.refresh();
    }

    // ---- lifecycle hooks from ChatArea ------------------------------------

    clearAll() {
        this.resume = null;
        this.closeField();
        for (const sessionId of this.bySession.keys()) this.clear(undefined, sessionId);
        this.refresh();
    }

    // A re-render replaces the passage under an open editor. Keep what was
    // typed and reopen it on the re-found passage once the render settles.
    beforeRender() {
        if (this.editing) {
            const { mode, note } = this.editing;
            this.resume = { mode, note, text: this.fieldInput.value };
        }
        this.closeField();
        this.toggleList(false);
        this.clearHighlight();
        this.renderComposer();
    }

    refresh() {
        this.renderComposer();
        this.app.updateInputState?.();
    }

    // Called once by ChatArea.render when it finishes, whatever path it took,
    // so a stored editor never reopens later from an unrelated refresh.
    resumeField() {
        const resume = this.resume;
        this.resume = null;
        if (!resume || this.editing) return;
        const { mode, note, text } = resume;
        const here = note.sessionId === this.currentSessionId();
        if (mode === 'edit' && !this.notes(note.sessionId).includes(note)) return;
        const range = here ? this.draftRange(note) : null;
        if (range || (mode === 'edit' && here)) {
            note.range = range;
            this.openField({ mode, note, fallbackAnchor: mode === 'edit' ? this.chipRow : undefined }, text);
        } else if (mode === 'new' ? text.trim() : text.trim() !== note.comment) {
            // The passage is gone (or another chat is open): keep the note rather than the typing.
            this.editing = { mode, note };
            this.commit({ focus: false, text });
        }
    }

    // A capped quote is still on screen in full; find it by its selected text.
    draftRange(note) {
        return this.findRange(note.complete === false ? { ...note, complete: true } : note);
    }

    reposition() {
        this.placeField();
    }

    isBusy() {
        return Boolean(this.editing);
    }

    // ---- creating and editing ----------------------------------------------

    begin(range, quote, complete = true) {
        const sessionId = this.currentSessionId();
        const content = closestElement(range?.commonAncestorContainer)?.closest?.('.message-content');
        const messageEl = content?.closest?.('[data-message-id]');
        if (!sessionId || !content || !messageEl || !String(quote || '').trim()) return false;
        let offset = 0;
        try {
            const before = document.createRange();
            before.setStart(content, 0);
            before.setEnd(range.startContainer, range.startOffset);
            offset = before.toString().length;
        } catch {
            offset = 0;
        }
        this.openField({
            mode: 'new',
            note: {
                sessionId,
                messageId: messageEl.dataset.messageId || '',
                laneId: content.closest('[data-council-lane-body]')?.dataset.councilLaneBody,
                text: range.toString(),
                offset,
                quote: String(quote),
                complete,
                comment: '',
                range: range.cloneRange()
            }
        });
        return true;
    }

    edit(note) {
        this.toggleList(false);
        note.range = this.draftRange(note);
        this.openField({ mode: 'edit', note, fallbackAnchor: this.chipRow }, note.comment);
    }

    commit({ focus = true, text } = {}) {
        const editing = this.editing;
        if (!editing) return;
        const comment = (text ?? this.fieldInput?.value ?? '').trim();
        if (editing.mode === 'new') {
            const note = { ...editing.note, range: null, id: this.nextId++, comment };
            const notes = this.bySession.get(note.sessionId) || [];
            notes.push(note);
            this.bySession.set(note.sessionId, notes);
            this.closeField();
            this.refresh();
        } else {
            // A send or scrub that captured the old comment must preserve this edit.
            if (editing.note.comment !== comment) editing.note.id = this.nextId++;
            editing.note.comment = comment;
            this.closeField();
            this.refresh();
        }
        if (focus) this.app.elements?.messageInput?.focus({ preventScroll: true });
    }

    cancel() {
        this.closeField();
    }

    remove(note) {
        this.clear([note.id], note.sessionId);
        const next = this.list?.querySelector('.annotation-remove');
        if (next) next.focus();
        else if (this.hasAny()) this.chipRow?.querySelector('.annotation-chip')?.focus();
        else this.app.elements?.messageInput?.focus({ preventScroll: true });
    }

    // ---- comment field -----------------------------------------------------

    ensureField() {
        if (this.field) return this.field;
        const field = document.createElement('div');
        field.className = 'annotation-field';
        field.dataset.state = 'closed';
        field.setAttribute('role', 'dialog');
        field.setAttribute('aria-label', 'Add to chat');
        field.innerHTML = `
            <textarea rows="2" class="annotation-field-input" placeholder="Add an optional comment…" aria-label="Optional comment" autocomplete="off" spellcheck="true"></textarea>
            <button type="button" class="annotation-field-send" aria-label="Save annotation" title="Save annotation">${CHECK_ICON}</button>
        `;
        this.fieldInput = field.querySelector('textarea');
        this.fieldInput.addEventListener('input', () => this.sizeField());
        this.fieldInput.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                this.commit();
            } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                this.cancel();
            }
        });
        // Keep focus in the input when the send button is pressed.
        field.addEventListener('pointerdown', (event) => {
            if (event.target !== this.fieldInput) event.preventDefault();
        });
        field.querySelector('.annotation-field-send').addEventListener('click', () => this.commit());
        document.body.appendChild(field);
        this.field = field;
        this.bindListeners();
        return field;
    }

    bindListeners() {
        if (this.listenersBound) return;
        this.listenersBound = true;
        // A touch pan begins with pointerdown but does not generate a click.
        // Clicking away keeps what was typed (including a cleared comment when
        // editing); only Esc discards it. An empty new card is simply dismissed.
        document.addEventListener('click', (event) => {
            if (!this.editing || this.field?.contains(event.target)) return;
            if (this.editing.mode === 'edit' || this.fieldInput.value.trim()) this.commit({ focus: false });
            else this.cancel();
        }, true);
        document.addEventListener('pointerdown', (event) => {
            const target = event.target;
            if (this.list?.dataset.state === 'open' && !this.list.contains(target) && !target.closest?.('.annotation-chip')) {
                this.toggleList(false);
            }
        }, true);
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || this.list?.dataset.state !== 'open') return;
            const restoreChipFocus = !this.listPreview;
            this.toggleList(false);
            if (restoreChipFocus) this.chipRow?.querySelector('.annotation-chip')?.focus();
        });
        window.addEventListener('resize', () => this.sizeField());
    }

    sizeField() {
        if (!this.editing) return;
        this.fieldInput.style.height = 'auto';
        this.fieldInput.style.height = `${this.fieldInput.scrollHeight}px`;
        this.placeField();
    }

    openField(editing, text = '') {
        const field = this.ensureField();
        this.editing = editing;
        this.fieldInput.value = text;
        this.fieldInput.placeholder = editing.mode === 'edit' ? 'Edit comment…' : 'Add an optional comment…';
        field.setAttribute('aria-label', editing.mode === 'edit' ? 'Edit annotation' : 'Add to chat');
        this.highlight(editing.note.range, { editing: true, scroll: editing.mode === 'edit' });
        this.sizeField();
        field.dataset.state = 'open';
        this.fieldInput.focus({ preventScroll: true });
        this.fieldInput.setSelectionRange(text.length, text.length);
    }

    closeField() {
        if (!this.editing) return;
        this.editing.note.range = null;
        this.editing = null;
        if (this.field) this.field.dataset.state = 'closed';
        if (this.fieldInput) this.fieldInput.value = '';
        this.clearHighlight();
    }

    // Same anchor rule as the selection pill: centred above the text, or
    // below it when there is no room, kept inside the chat area so it never
    // covers the header when its passage scrolls away.
    placeField() {
        const field = this.field;
        const range = this.editing?.note?.range;
        if (!field || !this.editing) return;
        const anchor = isLive(range) ? range : this.editing.fallbackAnchor;
        if (!anchor) {
            this.cancel();
            return;
        }
        const rect = anchor.getBoundingClientRect();
        const margin = 8;
        const width = field.offsetWidth || 320;
        const height = field.offsetHeight || 42;
        // Bounds: the visible transcript, between the header and the composer.
        const area = this.app.elements?.chatArea?.getBoundingClientRect?.();
        const composerTop = this.app.elements?.inputCard?.getBoundingClientRect?.().top;
        const topEdge = Math.max(0, area?.top ?? 0) + margin;
        const bottomEdge = Math.min(window.innerHeight, area?.bottom ?? window.innerHeight,
            composerTop > topEdge ? composerTop : Infinity) - margin;
        const leftEdge = Math.max(0, area?.left ?? 0) + margin;
        const rightEdge = Math.min(window.innerWidth, area?.right ?? window.innerWidth) - margin;
        const centerX = rect.left + rect.width / 2;
        const left = Math.min(Math.max(leftEdge, centerX - width / 2), Math.max(leftEdge, rightEdge - width));
        const above = rect.top - height - margin >= topEdge;
        const top = Math.min(above ? rect.top - height - margin : rect.bottom + margin, bottomEdge - height);
        field.style.setProperty('--annotation-origin', `${Math.round(centerX - left)}px ${above ? '100%' : '0%'}`);
        field.style.left = `${Math.round(left)}px`;
        field.style.top = `${Math.round(Math.max(topEdge, top))}px`;
        if (this.editHighlightOverlay && isLive(range)) this.paintEditHighlight(range);
    }

    // ---- on-demand source highlighting ------------------------------------

    findRange(note, verifyQuote) {
        const container = this.app.elements?.messagesContainer;
        if (!container || !note.messageId || note.complete === false) return null;
        const messageEl = Array.from(container.querySelectorAll('[data-message-id]'))
            .find(element => element.dataset.messageId === note.messageId);
        if (!messageEl || messageEl.dataset.scrubberRestored === 'true') return null;
        const scope = note.laneId === undefined ? messageEl
            : Array.from(messageEl?.querySelectorAll('[data-council-lane-body]') || [])
                .find(lane => lane.dataset.councilLaneBody === note.laneId);
        const content = scope?.querySelector('.message-content');
        if (!content) return null;
        const nodes = textNodesOf(content);
        const text = nodes.map(node => node.nodeValue);
        const needle = note.text ?? text.join('').slice(note.offset, note.offset + note.length);
        if (!needle || (note.text === undefined && needle.length !== note.length)) return null;
        const span = locateTextSpan(text, needle, note.offset);
        if (!span) return null;
        if (note.text !== undefined) note.offset = span.index;
        const range = document.createRange();
        range.setStart(nodes[span.start.node], span.start.offset);
        range.setEnd(nodes[span.end.node], span.end.offset);
        return !verifyQuote || verifyQuote(range) ? range : null;
    }

    clearHighlight() {
        clearTimeout(this.highlightTimer);
        this.editHighlightOverlay?.remove();
        this.editHighlightOverlay = null;
        globalThis.CSS?.highlights?.delete(ACTIVE_HIGHLIGHT);
        if (this.nativeRange) {
            const selection = window.getSelection();
            if (selection?.rangeCount && selection.getRangeAt(0) === this.nativeRange) selection.removeAllRanges();
            this.nativeRange = null;
        }
    }

    // Older browsers lose the native selection when typing into a textarea.
    // Paint only visible rectangles, without moving the caret or wrapping chat text.
    paintEditHighlight(range) {
        const overlay = this.editHighlightOverlay;
        const viewport = this.app.elements.chatArea.getBoundingClientRect();
        const marks = document.createDocumentFragment();
        for (const rect of range.getClientRects()) {
            const left = Math.max(rect.left, viewport.left);
            const right = Math.min(rect.right, viewport.right);
            const top = Math.max(rect.top, viewport.top);
            const bottom = Math.min(rect.bottom, viewport.bottom);
            if (right <= left || bottom <= top) continue;
            const mark = document.createElement('span');
            Object.assign(mark.style, { left: left + 'px', top: top + 'px',
                width: (right - left) + 'px', height: (bottom - top) + 'px' });
            marks.appendChild(mark);
        }
        overlay.replaceChildren(marks);
    }

    // `glide` is for a reveal the user asked for; programmatic scrolls stay instant.
    highlight(range, { editing = false, scroll = true, glide = false } = {}) {
        this.clearHighlight();
        if (!isLive(range)) return false;
        const area = this.app.elements.chatArea;
        const rect = range.getBoundingClientRect();
        const viewport = area.getBoundingClientRect();
        if (scroll && (rect.top < viewport.top || rect.bottom > viewport.bottom)) {
            // A glide keeps the reader oriented on the way to an earlier reply.
            const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
            area.scrollBy({ top: rect.top - viewport.top - Math.max(0, (viewport.height - rect.height) / 2),
                behavior: glide && !reduce ? 'smooth' : 'instant' });
        }
        if (globalThis.CSS?.highlights && typeof Highlight === 'function') {
            CSS.highlights.set(ACTIVE_HIGHLIGHT, new Highlight(range));
        } else if (editing) {
            const overlay = document.createElement('div');
            overlay.className = 'annotation-source-overlay';
            overlay.setAttribute('aria-hidden', 'true');
            document.body.appendChild(overlay);
            this.editHighlightOverlay = overlay;
            // openField positions the editor and paints its source together.
        } else {
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
            this.nativeRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
        }
        if (!editing) this.highlightTimer = setTimeout(() => this.clearHighlight(), 3000);
        return true;
    }

    // ---- composer chip and list ------------------------------------------------

    bindPreviewHover(element) {
        element.addEventListener('pointerenter', event => {
            if (event.pointerType !== 'mouse' || this.editing) return;
            clearTimeout(this.previewCloseTimer);
            if (this.list.dataset.state !== 'open' && element !== this.list) this.toggleList(true, true);
        });
        element.addEventListener('pointerleave', () => {
            if (!this.listPreview) return;
            // Allow the pointer to cross the gap between the chip and the list.
            clearTimeout(this.previewCloseTimer);
            this.previewCloseTimer = setTimeout(() => this.toggleList(false), 300);
        });
    }

    ensureComposer() {
        if (this.chipRow?.isConnected) return true;
        const previews = this.app.elements?.filePreviewsContainer || document.getElementById('file-previews-container');
        const card = previews?.closest?.('#input-card') || document.getElementById('input-card');
        if (!previews || !card) return false;
        const row = document.createElement('div');
        row.className = 'composer-annotations hidden';
        row.setAttribute('aria-live', 'polite');
        previews.before(row);
        const list = document.createElement('div');
        list.id = 'composer-annotation-list';
        list.className = 'annotation-list';
        list.dataset.state = 'closed';
        list.setAttribute('role', 'dialog');
        list.setAttribute('aria-label', 'Annotations');
        card.appendChild(list);
        this.chipRow = row;
        this.list = list;
        this.bindPreviewHover(list);
        list.addEventListener('focusin', () => {
            clearTimeout(this.previewCloseTimer);
            this.listPreview = false;
        });
        this.bindListeners();
        return true;
    }

    renderComposer() {
        const notes = this.notes();
        if (!notes.length && !this.chipRow) return;
        if (!this.ensureComposer()) return;
        const row = this.chipRow;
        const list = this.list;
        row.replaceChildren();
        list.replaceChildren();
        row.classList.toggle('hidden', !notes.length);
        if (!notes.length) {
            this.toggleList(false);
            return;
        }
        const bubble = document.createElement('div');
        bubble.className = 'annotation-chip-group';
        this.bindPreviewHover(bubble);
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'annotation-chip';
        chip.setAttribute('aria-controls', list.id);
        chip.setAttribute('aria-expanded', String(list.dataset.state === 'open'));
        chip.innerHTML = annotationIcon;
        const label = document.createElement('span');
        label.textContent = `${notes.length} annotation${notes.length === 1 ? '' : 's'}`;
        chip.appendChild(label);
        chip.addEventListener('click', () => this.toggleList(this.listPreview ? true : undefined));
        bubble.appendChild(chip);
        if (notes.length === 1) {
            bubble.appendChild(iconButton('annotation-chip-remove', 'Remove draft annotation', CLOSE_ICON, () => this.remove(notes[0])));
        }
        row.appendChild(bubble);

        notes.forEach((note, index) => {
            const item = document.createElement('div');
            item.className = 'annotation-item';
            const number = document.createElement('span');
            number.className = 'annotation-number';
            number.setAttribute('aria-hidden', 'true');
            number.textContent = `${index + 1}.`;
            const body = document.createElement('button');
            body.type = 'button';
            body.className = 'annotation-item-body';
            body.title = 'Show selected passage';
            body.addEventListener('click', () => {
                if (!this.highlight(this.draftRange(note), { glide: true })) {
                    this.app.showToast?.('The original passage is no longer available.', 'info');
                }
            });
            const quote = document.createElement('span');
            quote.className = 'annotation-item-quote';
            quote.textContent = (note.complete === false ? note.quote : note.text).replace(/\s+/g, ' ').trim();
            body.appendChild(quote);
            if (note.comment) {
                const comment = document.createElement('span');
                comment.className = 'annotation-item-comment';
                comment.textContent = note.comment;
                body.appendChild(comment);
            }
            const edit = iconButton('annotation-edit', `Edit annotation ${index + 1}`, PENCIL_ICON, () => this.edit(note));
            const remove = iconButton('annotation-remove', `Remove annotation ${index + 1}`, TRASH_ICON, () => this.remove(note));
            item.append(number, body, edit, remove);
            list.appendChild(item);
        });
    }

    toggleList(force, preview = false) {
        if (!this.list) return;
        clearTimeout(this.previewCloseTimer);
        const open = (force ?? this.list.dataset.state !== 'open') && this.hasAny();
        this.list.dataset.state = open ? 'open' : 'closed';
        if (!this.editing && !preview && !this.listPreview) this.clearHighlight();
        this.listPreview = open && preview;
        // Opening never moves the chat; selecting a note reveals its passage.
        if (open && !preview) this.list.querySelector('.annotation-item-body')?.focus({ preventScroll: true });
        this.chipRow?.querySelector('.annotation-chip')?.setAttribute('aria-expanded', String(open));
    }
}
