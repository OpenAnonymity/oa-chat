import { normalizeChartArtifacts, normalizeMessageChartArtifacts } from '../domain/chartArtifacts.js';
import { withoutPdfTextCache } from '../domain/pdfContent.js';
import { normalizeMemoryRetrievalFailureReason } from './memoryRetrievalError.js';
import {
    normalizeCouncilConfig,
    normalizeResponseMode
} from '../domain/councilConfig.js';

function serializeMemoryRetrievalFailure(failure) {
    return normalizeMemoryRetrievalFailureReason(failure);
}

export function buildBaseSharePayload(session, messages, options = {}) {
    const defaultBackendId = options.defaultBackendId || '';
    return {
        version: 1,
        session: {
            title: session.title,
            model: session.model,
            createdAt: session.createdAt,
            updatedAt: session.updatedAt,
            searchEnabled: session.searchEnabled,
            inferenceBackend: session.inferenceBackend || defaultBackendId,
            responseMode: normalizeResponseMode(session.responseMode),
            councilConfig: normalizeCouncilConfig(session.councilConfig, session.model)
        },
        messages: messages.map(m => {
            const msg = {
                role: m.role,
                content: m.content,
                timestamp: m.timestamp,
                model: m.model,
                files: withoutPdfTextCache(m.files),
                images: m.images,
                reasoning: m.reasoning,
                reasoningDuration: m.reasoningDuration,
                tokenCount: m.tokenCount
            };

            if (m.turnId) msg.turnId = m.turnId;
            // Client-rendered charts travel as their validated spec only.
            const artifacts = normalizeChartArtifacts(m.artifacts);
            if (artifacts.length > 0) msg.artifacts = artifacts;
            if (m.parentUserMessageId) msg.parentUserMessageId = m.parentUserMessageId;
            if (m.councilRequest) msg.councilRequest = m.councilRequest;
            if (m.council) msg.council = m.council;

            // Preserve memory agent fields for proper rendering in shared view.
            if (m.isLocalOnly) msg.isLocalOnly = true;
            if (Array.isArray(m.agentTrace) && m.agentTrace.length > 0) {
                msg.agentTrace = m.agentTrace;
            }
            if (m.memoryRetrievalAssessment) {
                msg.memoryRetrievalAssessment = m.memoryRetrievalAssessment;
            }
            const memoryRetrievalFailure = serializeMemoryRetrievalFailure(m.memoryRetrievalFailure);
            if (memoryRetrievalFailure) {
                msg.memoryRetrievalFailure = memoryRetrievalFailure;
            }
            if (m.ciPromptDraft) {
                msg.ciPromptDraft = m.ciPromptDraft;
                // Normalize pending approval to approved for shared context
                // because recipients cannot interact with approval UI.
                const status = m.memoryApprovalPrompt?.status;
                if (status === 'approved' || status === 'pending') {
                    msg.memoryApprovalPrompt = { status: 'approved' };
                }
            }

            return normalizeMessageChartArtifacts(msg);
        })
    };
}
