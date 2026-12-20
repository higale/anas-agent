import OpenAI, { type ClientOptions } from 'openai'

export type OpenAiModelOptions = Omit<ClientOptions, 'apiKey' | 'adminAPIKey' | 'useCustomHeadersFromEnv'> & { apiKey: string }

/** Chat Completions and Responses must use the same provider-scoped credentials. */
export class OpenAiModelClient extends OpenAI {
  constructor(options: OpenAiModelOptions) {
    super({ ...options, adminAPIKey: null, useCustomHeadersFromEnv: false, maxRetries: 0 })
    if (new URL(this.baseURL).origin !== 'https://api.openai.com') {
      this.organization = options.organization ?? null
      this.project = options.project ?? null
    }
  }
}
