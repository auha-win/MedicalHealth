package com.neusoft.cloudclinic.patient.dto;

import com.neusoft.cloudclinic.common.security.InternalActorEnvelope;
import jakarta.validation.constraints.Size;

/**
 * Pure-persistence payload for a pre-consultation AI agent turn. {@code actor} is mandatory
 * (carried in the POST body); the patient-service never calls an AI client while recording it.
 *
 * <p>The optional triage-conclusion fields let the AI agent chat persist the same
 * {@code triage_result} / recommended-department state that the legacy one-shot triage wrote,
 * so the patient portal and 3D navigation can restore the recommendation after a reload.</p>
 */
public record AiAgentTurnRequest(InternalActorEnvelope actor, Long sessionId,
        @Size(max = 255) String chiefComplaint, String symptomDescription, String medicalHistory,
        @Size(max = 255) String visitPurpose, String userMessage, String assistantMessage,
        String conversationSummary, String triageSummary, String promptVersion, String aiRecordId,
        String ragHitSummary, Long recommendedDepartmentId, @Size(max = 128) String recommendedDepartmentName,
        String recommendationReason, String triageUrgency, String aiCallStatus) {

    /** Backwards-compatible constructor for callers that carry no triage conclusion. */
    public AiAgentTurnRequest(InternalActorEnvelope actor, Long sessionId, String chiefComplaint,
            String symptomDescription, String medicalHistory, String visitPurpose, String userMessage,
            String assistantMessage, String conversationSummary, String triageSummary, String promptVersion,
            String aiRecordId, String ragHitSummary) {
        this(actor, sessionId, chiefComplaint, symptomDescription, medicalHistory, visitPurpose, userMessage,
                assistantMessage, conversationSummary, triageSummary, promptVersion, aiRecordId, ragHitSummary,
                null, null, null, null, null);
    }
}
