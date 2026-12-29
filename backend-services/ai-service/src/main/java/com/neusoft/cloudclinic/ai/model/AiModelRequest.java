package com.neusoft.cloudclinic.ai.model;

import com.neusoft.cloudclinic.ai.domain.AiScenario;
import java.util.Map;

public record AiModelRequest(
        AiScenario scenario,
        String promptTemplate,
        String promptVersion,
        Map<String, Object> input,
        Map<String, Object> ragContext,
        String responseContract
) {
    public AiModelRequest {
        input = input == null ? Map.of() : input;
        ragContext = ragContext == null ? Map.of() : ragContext;
    }

    /**
     * Convenience constructor for scenarios without an explicit JSON output contract; the adapter
     * keeps its generic instructions only.
     */
    public AiModelRequest(AiScenario scenario, String promptTemplate, String promptVersion,
            Map<String, Object> input, Map<String, Object> ragContext) {
        this(scenario, promptTemplate, promptVersion, input, ragContext, null);
    }
}
