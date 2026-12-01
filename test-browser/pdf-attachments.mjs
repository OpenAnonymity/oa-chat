import { chatDB } from '../chat/db.js';
import { validateInferenceInput } from '../chat/services/inference/inputLimits.js';
import { extractPdfText, prepareLegacyPdfText } from '../chat/services/pdfText.js';
import { fileToMultimodalContent } from '../chat/services/fileUtils.js';
import { processMessagesForApi } from '../chat/domain/messageContent.js';

const assert = (ok, message) => { if (!ok) throw new Error(message); };
function pdfFile(pages) {
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
        `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    for (const ops of pages) {
        objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
            `<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
    }
    let bytes = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((obj, i) => {
        offsets.push(bytes.length);
        bytes += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    });
    const xref = bytes.length;
    bytes += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
    bytes += offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
    bytes += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new File([bytes], 'report.pdf', { type: 'application/pdf' });
}

async function run() {
    const words = 'BT /F1 12 Tf 50 700 Td (An example annual report) Tj ET';
    const image = 'q 612 0 0 792 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 22> EI Q';
    const file = pdfFile([words, words.replace('annual report', 'second page')]);
    const text = await extractPdfText(file);
    assert(text?.includes('[Page 1]') && text.includes('example second page'), 'Two-page local extraction failed');
    assert((await fileToMultimodalContent(file)).type === 'text', 'Raw file adapter did not use text');
    const original = (await fileToMultimodalContent(file, { originalPdf: true })).file.file_data;
    for (const pages of [[image], [words, image], [image + ' 3 Tr ' + words], [image + ' ' + words]]) {
        assert(await extractPdfText(pdfFile(pages)) === null, 'Scan lost its original pages');
    }
    assert(await extractPdfText(new File(['broken'], 'broken.pdf')) === null, 'Malformed PDF accepted');

    const session = {};
    const originalHistory = [{ role: 'user', content: 'Read this report', files: [
        { type: file.type, name: file.name, dataUrl: original }
    ] }];
    const prepared = await prepareLegacyPdfText(originalHistory, session);
    assert(originalHistory[0].files[0].pdfText === undefined, 'Legacy message mutated');
    assert(prepared[0].files[0].pdfText === text, 'Legacy PDF failed to extract');
    const followUp = question => processMessagesForApi([...structuredClone(prepared), { role: 'user', content: question }], 'model')[0].content;
    assert(followUp('Explain the business').includes('example second page'), 'Ordinary follow-up lost text');
    assert(followUp('What does the chart show?')[1].file.file_data === original, 'Chart request lost PDF');
    const store = new chatDB.constructor();
    store.dbName = 'oa-pdf-fixture-' + crypto.randomUUID();
    try {
        await store.init();
        const message = { ...prepared[0], id: 'pdf', sessionId: 'fixture', timestamp: 1 };
        await store.saveSessionWithMessages({ id: 'fixture', title: 'PDF fixture' }, [message]);
        store.db.close();
        store.db = null;
        await store.init();
        const history = await store.getSessionMessages('fixture');
        assert(history[0].files[0].pdfText === text && history[0].files[0].dataUrl === original,
            'Saved chat lost the text or original PDF after reopening');
        const smallContext = { context_length: 28 };
        const visualTurn = [...history, { role: 'user', content: 'Read chart' }];
        validateInferenceInput(visualTurn, smallContext);
        let blocked = false;
        try { validateInferenceInput([...history, { role: 'user', content: 'Read it' }], smallContext); }
        catch (error) { blocked = error.code === 'INFERENCE_CONTEXT_TOO_LARGE'; }
        assert(blocked, 'The projected text escaped the context check');
    } finally {
        store.db?.close();
        indexedDB.deleteDatabase(store.dbName);
    }
    return 'PASS';
}
run().then(result => document.querySelector('#result').textContent = result)
    .catch(error => document.querySelector('#result').textContent = 'FAIL ' + error.message);
