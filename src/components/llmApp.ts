import { getBackendSrv } from '@grafana/runtime';

const LLM_APP_URL = '/api/plugins/grafana-llm-app';
const QUIET = { showErrorAlert: false, showSuccessAlert: false };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface HealthResponse {
  details?: { llmProvider?: { configured?: boolean } };
}

interface ChatCompletionsResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

/** Whether the Grafana LLM app is installed, enabled and has a configured provider. */
export const llmAppEnabled = async (): Promise<boolean> => {
  try {
    const health = await getBackendSrv().get<HealthResponse>(`${LLM_APP_URL}/health`, undefined, undefined, QUIET);
    return health.details?.llmProvider?.configured === true;
  } catch {
    return false;
  }
};

/** Sends an OpenAI-shaped chat completion request through the LLM app and returns the reply text. */
export const chatCompletion = async (messages: ChatMessage[]): Promise<string> => {
  const response = await getBackendSrv().post<ChatCompletionsResponse>(
    `${LLM_APP_URL}/resources/llm/v1/chat/completions`,
    { model: 'base', messages },
    QUIET
  );
  return response.choices?.[0]?.message?.content ?? '';
};
