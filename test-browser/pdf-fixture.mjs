export function pdfFile(pages) {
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
