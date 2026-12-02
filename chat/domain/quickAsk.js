export const QUICK_ASK_MODEL_IDS = Object.freeze([
    'openai/gpt-6-luna',
    'mistralai/mistral-small-3.2-24b-instruct',
    'amazon/nova-micro-v1'
]);

// Fallback catalog rates in USD per token, including long-context tiers.
export function hasLowQuickAskRates(pricing) {
    const within = (rate, limit) => (
        (typeof rate === 'number' || (typeof rate === 'string' && rate.trim() !== '')) &&
        Number.isFinite(Number(rate)) && Number(rate) >= 0 && Number(rate) <= limit
    );
    const tiers = pricing?.overrides ?? [];
    return Array.isArray(tiers) && [pricing, ...tiers].every(tier =>
        tier && within(tier.prompt ?? pricing.prompt, 0.10 / 1_000_000) &&
        within(tier.completion ?? pricing.completion, 0.50 / 1_000_000));
}

const DEFAULT_MAX_SELECTION_CHARS = 240;

export function normalizeQuickAskSelection(text, options = {}) {
    const maxChars = Number.isFinite(options.maxChars)
        ? Math.max(1, options.maxChars)
        : DEFAULT_MAX_SELECTION_CHARS;
    const normalized = String(text || '')
        .replace(/\s+/g, ' ')
        .trim();

    if (!normalized) return '';
    if (normalized.length <= maxChars) return normalized;
    return `${normalized.slice(0, maxChars).trimEnd()}...`;
}

export function buildQuickAskQuestion(selection) {
    const normalized = normalizeQuickAskSelection(selection);
    return normalized ? `Briefly explain "${normalized}" in context.` : '';
}

export function buildQuickAskMessages(conversationMessages, selection) {
    const question = buildQuickAskQuestion(selection);
    if (!question) return [];
    const baseMessages = Array.isArray(conversationMessages) ? conversationMessages : [];
    return [
        ...baseMessages,
        {
            role: 'user',
            content: question
        }
    ];
}
