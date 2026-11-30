// "Add to chat" annotations: quotes of response text, each with an optional
// comment, that travel with the next message.
//
// Pressing Add to chat turns the selection into a comment field anchored to
// it. Enter keeps the quote highlighted (CSS Custom Highlight API, so the
// rendered message is never edited), puts a small footnote number in the
// gutter, and shows an "N annotations" chip in the composer whose list can
// review and remove them. On send, app.js prepends them to the message via
// composeAnnotatedMessage; the accepted send clears them.
//
// Annotations are kept per conversation, in memory for this tab. A re-render
// re-finds each quote by its text (nearest its old offset); a quote that is
// gone keeps its chip entry but loses its highlight and number.

import { locateTextSpan } from '../domain/quickAsk.js';

const HIGHLIGHT = 'oa-annotation';
const DRAFT_HIGHLIGHT = 'oa-annotation-draft';
const MARK_SIZE = 18;
const MARK_GAP = 6;

const SEND_ICON = '<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="w-4 h-4" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 10.5 12 3m0 0 7.5 7.5M12 3v18" /></svg>';
const NOTE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" width="15" height="15" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v10a1.5 1.5 0 0 1-1.5 1.5H9l-4 3.5V17a1 1 0 0 1-1-1z M8.5 9h7 M8.5 12.5h4.5" /></svg>';
const REMOVE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" width="14" height="14" aria-hidden="true"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18" /></svg>';

function supportsHighlights() {
    return typeof CSS !== 'undefined' && Boolean(CSS.highlights) && typeof Highlight !== 'undefined';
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
        this.markObserver = null;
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
            annotations: notes.map(note => ({ quote: note.quote, comment: note.comment }))
        };
    }

    clear(ids, sessionId = this.currentSessionId()) {
        if (this.editing?.note.sessionId === sessionId && (!ids || ids.includes(this.editing.note.id))) this.closeField();
        const notes = this.bySession.get(sessionId);
        if (!notes?.length) return;
        const remove = new Set(ids || notes.map(note => note.id));
        for (const note of notes) if (remove.has(note.id)) note.mark?.remove();
        const kept = notes.filter(note => !remove.has(note.id));
        if (kept.length) this.bySession.set(sessionId, kept);
        else this.bySession.delete(sessionId);
        if (sessionId === this.currentSessionId()) this.refresh();
    }

    // ---- lifecycle hooks from ChatArea ------------------------------------

    clearAll() {
        this.closeField();
        for (const sessionId of this.bySession.keys()) this.clear(undefined, sessionId);
        this.refresh();
    }

    beforeRender() {
        this.closeField();
        this.toggleList(false);
        this.markObserver?.disconnect();
        // Release detached transcript DOM, and hide the old chip while the
        // new conversation loads. Only plain annotation data survives a render.
        for (const notes of this.bySession.values()) {
            for (const note of notes) {
                note.mark?.remove();
                note.mark = null;
                note.range = null;
            }
        }
        this.paintHighlights();
        this.renderComposer();
    }

    // After a render or session switch: find quotes again and redraw.
    refresh() {
        const container = this.app.elements?.messagesContainer;
        for (const note of this.notes()) {
            if (isLive(note.range) && container?.contains(note.range.startContainer)) continue;
            note.mark?.remove();
            note.mark = null;
            note.range = this.findRange(note);
        }
        this.paintHighlights();
        this.placeMarks();
        this.renderComposer();
        this.app.updateInputState?.();
    }

    reposition() {
        this.placeField();
    }

    isBusy() {
        return Boolean(this.editing);
    }

    // ---- creating and editing ----------------------------------------------

    begin(range, quote) {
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
                comment: '',
                range: range.cloneRange(),
                mark: null
            }
        });
        return true;
    }

    edit(note) {
        if (!isLive(note?.range)) return;
        this.openField({ mode: 'edit', note }, note.comment);
    }

    commit() {
        const editing = this.editing;
        if (!editing) return;
        const comment = this.fieldInput.value.trim();
        if (editing.mode === 'new') {
            const note = { ...editing.note, id: this.nextId++, comment };
            const notes = this.bySession.get(note.sessionId) || [];
            notes.push(note);
            this.bySession.set(note.sessionId, notes);
            this.closeField();
            this.refresh();
            note.mark?.setAttribute('data-state', 'enter');
            requestAnimationFrame(() => requestAnimationFrame(() => note.mark?.removeAttribute('data-state')));
        } else {
            // A send or scrub that captured the old comment must preserve this edit.
            if (editing.note.comment !== comment) editing.note.id = this.nextId++;
            editing.note.comment = comment;
            this.closeField();
            this.refresh();
        }
        this.app.elements?.messageInput?.focus({ preventScroll: true });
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
            <input type="text" class="annotation-field-input" placeholder="Add an optional comment…" aria-label="Optional comment" enterkeyhint="send" autocomplete="off" spellcheck="true">
            <button type="button" class="annotation-field-send" aria-label="Add to chat">${SEND_ICON}</button>
        `;
        this.fieldInput = field.querySelector('input');
        this.fieldInput.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.isComposing) {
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
        document.addEventListener('pointerdown', (event) => {
            const target = event.target;
            if (this.editing && !this.field?.contains(target) && !target.closest?.('.annotation-mark')) this.cancel();
            if (this.list?.dataset.state === 'open' && !this.list.contains(target) && !target.closest?.('.annotation-chip')) {
                this.toggleList(false);
            }
        }, true);
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || this.list?.dataset.state !== 'open') return;
            this.toggleList(false);
            this.chipRow?.querySelector('.annotation-chip')?.focus();
        });
        window.addEventListener('resize', () => {
            this.placeField();
            this.placeMarks();
        });
    }

    openField(editing, text = '') {
        const field = this.ensureField();
        this.editing = editing;
        this.fieldInput.value = text;
        this.fieldInput.placeholder = editing.mode === 'edit' ? 'Edit comment…' : 'Add an optional comment…';
        for (const note of this.notes()) note.mark?.toggleAttribute('data-active', editing.mode === 'edit' && editing.note === note);
        this.paintHighlights();
        this.placeField();
        field.dataset.state = 'open';
        requestAnimationFrame(() => {
            if (this.editing !== editing) return;
            this.fieldInput.focus({ preventScroll: true });
            this.fieldInput.setSelectionRange(text.length, text.length);
        });
    }

    closeField() {
        if (!this.editing) return;
        this.editing = null;
        if (this.field) this.field.dataset.state = 'closed';
        if (this.fieldInput) this.fieldInput.value = '';
        for (const note of this.notes()) note.mark?.removeAttribute('data-active');
        this.paintHighlights();
    }

    // Same anchor rule as the selection pill: centred above the text, or
    // below it when there is no room, kept inside the viewport.
    placeField() {
        const field = this.field;
        const range = this.editing?.note?.range;
        if (!field || !range) return;
        if (!isLive(range)) {
            this.cancel();
            return;
        }
        const rect = range.getBoundingClientRect();
        const margin = 8;
        const width = field.offsetWidth || 320;
        const height = field.offsetHeight || 42;
        const centerX = rect.left + rect.width / 2;
        const left = Math.min(Math.max(margin, centerX - width / 2), window.innerWidth - width - margin);
        const above = rect.top - height - margin > margin;
        const top = above ? rect.top - height - margin : Math.min(rect.bottom + margin, window.innerHeight - height - margin);
        field.style.setProperty('--annotation-origin', `${Math.round(centerX - left)}px ${above ? '100%' : '0%'}`);
        field.style.left = `${Math.round(left)}px`;
        field.style.top = `${Math.round(Math.max(margin, top))}px`;
    }

    // ---- highlights and gutter numbers ---------------------------------------

    findRange(note) {
        const container = this.app.elements?.messagesContainer;
        if (!container || !note.messageId) return null;
        const messageEl = Array.from(container.querySelectorAll('[data-message-id]'))
            .find(element => element.dataset.messageId === note.messageId);
        const scope = note.laneId === undefined ? messageEl
            : Array.from(messageEl?.querySelectorAll('[data-council-lane-body]') || [])
                .find(lane => lane.dataset.councilLaneBody === note.laneId);
        const content = scope?.querySelector('.message-content');
        if (!content) return null;
        const nodes = textNodesOf(content);
        const span = locateTextSpan(nodes.map(node => node.nodeValue), note.text, note.offset);
        if (!span) return null;
        const range = document.createRange();
        range.setStart(nodes[span.start.node], span.start.offset);
        range.setEnd(nodes[span.end.node], span.end.offset);
        return range;
    }

    paintHighlights() {
        if (!supportsHighlights()) return;
        const ranges = this.notes().map(note => note.range).filter(isLive);
        if (ranges.length) CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
        else CSS.highlights.delete(HIGHLIGHT);
        const draft = this.editing?.mode === 'new' ? this.editing.note.range : null;
        if (isLive(draft)) CSS.highlights.set(DRAFT_HIGHLIGHT, new Highlight(draft));
        else CSS.highlights.delete(DRAFT_HIGHLIGHT);
    }

    placeMarks() {
        const notes = this.notes();
        const areaRight = this.app.elements?.chatArea?.getBoundingClientRect?.().right ?? window.innerWidth;
        const placed = [];
        notes.forEach((note, index) => {
            const host = isLive(note.range) ? closestElement(note.range.startContainer)?.closest?.('.message-assistant') : null;
            if (!host) {
                note.mark?.remove();
                note.mark = null;
                return;
            }
            if (!note.mark || note.mark.parentElement !== host) {
                note.mark?.remove();
                const mark = document.createElement('button');
                mark.type = 'button';
                mark.className = 'annotation-mark';
                mark.addEventListener('click', (event) => {
                    event.stopPropagation();
                    this.edit(note);
                });
                host.classList.add('has-annotations');
                host.appendChild(mark);
                note.mark = mark;
                this.observeHost(host);
            }
            const number = index + 1;
            note.mark.textContent = String(number);
            note.mark.setAttribute('aria-label', `Annotation ${number}${note.comment ? `: ${note.comment}` : ''}. Edit comment`);
            const hostRect = host.getBoundingClientRect();
            const rects = note.range.getClientRects();
            const lineRect = rects.length ? rects[0] : note.range.getBoundingClientRect();
            let top = lineRect.top - hostRect.top + (lineRect.height - MARK_SIZE) / 2;
            for (const other of placed) {
                if (other.host === host && Math.abs(other.top - top) < MARK_SIZE + 4) top = other.top + MARK_SIZE + 4;
            }
            placed.push({ host, top });
            const fitsOutside = hostRect.right + MARK_GAP + MARK_SIZE + 4 <= areaRight;
            note.mark.style.top = `${Math.round(top)}px`;
            note.mark.style.left = fitsOutside
                ? `${Math.round(hostRect.width + MARK_GAP)}px`
                : `${Math.round(hostRect.width - MARK_SIZE - 8)}px`;
        });
    }

    observeHost(host) {
        if (typeof ResizeObserver === 'undefined') return;
        this.markObserver ||= new ResizeObserver(() => this.placeMarks());
        this.markObserver.observe(host);
    }

    // ---- composer chip and list ------------------------------------------------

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
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'annotation-chip';
        chip.setAttribute('aria-controls', list.id);
        chip.setAttribute('aria-expanded', String(list.dataset.state === 'open'));
        chip.innerHTML = NOTE_ICON;
        const label = document.createElement('span');
        label.textContent = `${notes.length} annotation${notes.length === 1 ? '' : 's'}`;
        chip.appendChild(label);
        chip.addEventListener('click', () => this.toggleList());
        row.appendChild(chip);

        notes.forEach((note, index) => {
            const item = document.createElement('div');
            item.className = 'annotation-item';
            const number = document.createElement('span');
            number.className = 'annotation-number';
            number.setAttribute('aria-hidden', 'true');
            number.textContent = String(index + 1);
            const body = document.createElement('div');
            body.className = 'annotation-item-body';
            const quote = document.createElement('p');
            quote.className = 'annotation-item-quote';
            quote.textContent = note.text.replace(/\s+/g, ' ').trim();
            body.appendChild(quote);
            if (note.comment) {
                const comment = document.createElement('p');
                comment.className = 'annotation-item-comment';
                comment.textContent = note.comment;
                body.appendChild(comment);
            }
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'annotation-remove';
            remove.setAttribute('aria-label', `Remove annotation ${index + 1}`);
            remove.innerHTML = REMOVE_ICON;
            remove.addEventListener('click', (event) => {
                event.stopPropagation();
                this.remove(note);
            });
            item.append(number, body, remove);
            list.appendChild(item);
        });
    }

    toggleList(force) {
        if (!this.list) return;
        const open = (force ?? this.list.dataset.state !== 'open') && this.hasAny();
        this.list.dataset.state = open ? 'open' : 'closed';
        if (open) this.list.querySelector('.annotation-remove')?.focus({ preventScroll: true });
        this.chipRow?.querySelector('.annotation-chip')?.setAttribute('aria-expanded', String(open));
    }
}
