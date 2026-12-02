// Decide from the user's words, before memory or attachment text is appended.
const visualReference = /\b(charts?|graphs?|diagrams?|figures?|figs?\.?|illustrations?|photos?|pictures?|images?|tables?|layouts?|maps?|legends?|axes|axis|colou?rs?|fonts?|formatting|typeface|handwrit(?:ing|ten)|screenshots?|signatures?|logos?|scans?|visual(?:ly|s)?|scatterplots?|plots?|columns?|rows?|captions?|footers?|headers?|highlighted|shaded|circled|dotted|dashed|red line|blue line|bars?|trendlines?|(?:top|bottom|upper|lower)[ -](?:left|right)|original pdf)\b/i;
const outputFormat = /\b(?:as|in|into|using) (?:an? |a simple |a markdown )(?:table|chart|graph|diagram)\b(?!\s+(?:on|from|in|of)\b)/gi;
const continuation = /^(?:why[?!. ]*$|how so\b|(?:and |what about )(?:the |that |this |those |it\b)|explain (?:it|that|this)\b|tell me more\b|what does (?:it|that|this)\b|go on\b|continue\b)/i;

export function isPdfAttachment(file) {
    return file?.detectedType === 'pdf' || file?.type === 'application/pdf' || /\.pdf$/i.test(file?.name || '');
}

export function withoutPdfTextCache(files) {
    if (!Array.isArray(files)) return files;
    return files.map(file => {
        if (file?.pdfText === undefined) return file;
        const { pdfText, ...original } = file;
        return original;
    });
}

export function needsOriginalPdf(messages, question) {
    const userTurns = messages.filter(message => message.role === 'user' && !message.isLocalOnly);
    const content = question ?? userTurns.at(-1)?.content;
    const prompt = Array.isArray(content) ? content.find(part => part?.type === 'text')?.text : content;
    const visual = value => typeof value === 'string' && visualReference.test(value.replace(outputFormat, ''));
    if (visual(prompt)) return true;
    if (typeof prompt !== 'string' || !continuation.test(prompt.trim())) return false;
    const previous = question == null ? userTurns.at(-2) : userTurns.at(-1);
    return visual(previous?.content);
}

export function pdfDocumentText(name, text) {
    return `--- File: ${name} (document content) ---\n${text}\n--- End of file ---`;
}
