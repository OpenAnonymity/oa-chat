// The versioned modules ship as static assets in both the source and bundled app.
import { waitForSignal } from './inference/reliability.js';
import { isPdfAttachment, needsOriginalPdf } from '../domain/pdfContent.js';

const MAX_PAGES = 500;
const MAX_CHARS = 2_000_000;
const filesInUse = new WeakMap();
const legacyBySession = new WeakMap();

// An image is painted in a unit square. The determinant of the current
// transform gives its area in page units, including rotation and nesting.
function pageNeedsPixels(page, ops, OPS) {
    const [x0, y0, x1, y1] = page.view;
    const pageArea = Math.abs((x1 - x0) * (y1 - y0));
    const scaleOf = matrix => Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]);
    const stack = [];
    let scale = 1, imageArea = 0;
    for (let index = 0; index < ops.fnArray.length; index++) {
        const op = ops.fnArray[index], args = ops.argsArray[index];
        if (op === OPS.setTextRenderingMode && (args[0] & 3) === 3) return true;
        if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
            stack.push(scale);
            if (op === OPS.paintFormXObjectBegin && args[0]) scale *= scaleOf(args[0]);
        } else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) {
            scale = stack.pop() ?? 1;
        } else if (op === OPS.transform) {
            scale *= scaleOf(args);
        } else if (op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject || op === OPS.paintImageMaskXObject) {
            imageArea += scale;
        } else if (op === OPS.paintImageXObjectRepeat) {
            imageArea += scale * Math.abs(args[1] * args[2]) * args[3].length / 2;
        } else if (op === OPS.paintInlineImageXObjectGroup || op === OPS.paintImageMaskXObjectGroup || op === OPS.paintImageMaskXObjectRepeat) {
            // Optimized image groups can contain tiled scans.
            return true;
        }
        if (imageArea > pageArea * 0.5) return true;
    }
    return false;
}

async function readPdfText(bytes) {
    const root = new URL('vendor/pdfjs-6.5.438/', document.baseURI);
    const { getDocument, GlobalWorkerOptions, OPS } = await import(new URL('pdf.min.mjs', root).href);
    GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', root).href;
    const task = getDocument({ data: bytes, stopAtErrors: true, useSystemFonts: false,
        useWorkerFetch: false, useWasm: false, disableFontFace: true, maxImageSize: 16_000_000, verbosity: 0 });
    let timer;
    try {
        const pages = async () => {
            const pdf = await task.promise;
            if (pdf.numPages > MAX_PAGES) return null;
            const text = [];
            let total = 0;
            for (let index = 1; index <= pdf.numPages; index++) {
                const page = await pdf.getPage(index);
                const content = await page.getTextContent();
                const lines = [];
                for (const item of content.items) {
                    if (typeof item.str !== 'string') continue;
                    total += item.str.length + 1;
                    if (total > MAX_CHARS) return null;
                    lines.push(item.str, item.hasEOL ? '\n' : ' ');
                }
                const body = lines.join('').trim();
                // A page number or running header alone is not a readable page.
                if (!/(?:[\p{L}\p{N}][^\p{L}\p{N}]*){12}/u.test(body) || /[\uFFFD\p{Co}]/u.test(body)) return null;
                // OCR software commonly paints an invisible text layer over a scan.
                const ops = await page.getOperatorList();
                if (pageNeedsPixels(page, ops, OPS)) return null;
                text.push(`[Page ${index}]\n${body}`);
                page.cleanup();
            }
            return text.join('\n\n');
        };
        return await Promise.race([pages(), new Promise(resolve => {
            timer = setTimeout(() => resolve(null), 15_000);
        })]);
    } finally {
        clearTimeout(timer);
        await task.destroy();
    }
}

export function extractPdfText(file, signal) {
    signal?.throwIfAborted();
    if (!filesInUse.has(file)) {
        filesInUse.set(file, file.arrayBuffer().then(readPdfText).catch(() => null));
    }
    return waitForSignal(filesInUse.get(file), signal);
}

// Old chats only stored the original. Derive their text on demand without a
// database rewrite that could race a message edit or recreate a deleted chat.
export async function prepareLegacyPdfText(messages, session, { question, signal } = {}) {
    signal?.throwIfAborted();
    if (needsOriginalPdf(messages, question)) return messages;
    const prepared = [];
    for (const message of messages) {
        prepared.push(message);
        if (message.role !== 'user' || message.isLocalOnly) continue;
        let files;
        for (const [index, file] of (message.files || []).entries()) {
            if (!isPdfAttachment(file) || file.pdfText !== undefined) continue;
            const url = file.dataUrl;
            if (typeof url !== 'string' || url.length > 14_000_000 || !/^data:[^,]{0,120};base64,/i.test(url)) continue;
            let cache = session && legacyBySession.get(session);
            if (!cache && session) legacyBySession.set(session, cache = new Map());
            let pending = cache?.get(url);
            if (!pending) {
                pending = Promise.resolve().then(() => {
                    const decoded = atob(url.slice(url.indexOf(',') + 1));
                    return readPdfText(Uint8Array.from(decoded, c => c.charCodeAt(0)));
                }).catch(() => null);
                if (cache?.size >= 4) cache.delete(cache.keys().next().value);
                cache?.set(url, pending);
            }
            files ||= [...message.files];
            files[index] = { ...file, pdfText: await waitForSignal(pending, signal) };
        }
        if (files) prepared[prepared.length - 1] = { ...message, files };
    }
    return prepared;
}
