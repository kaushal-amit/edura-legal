import AnthropicBedrock, { AnthropicBedrockMantle, type BedrockMantleClientOptions } from '@anthropic-ai/bedrock-sdk';
import type { ModelTier } from '@edura/shared';
import { buildMessageParams, streamChat, type MessagesStreamClient } from './anthropic.js';
import { bedrockConfig, isBedrockModelId, type BedrockConfig, type Env } from './provider-config.js';
import type { ChatRequest, ChatResponse, LLMProvider } from './types.js';

/**
 * Extra client options, for tests only (`fetch` to stub the HTTP boundary, `providerChainResolver` for fixed
 * credentials). Production passes nothing: credentials come from the default AWS chain (env keys, a profile,
 * SSO, or the EC2 instance role through IMDS).
 */
export interface BedrockClientOverrides {
  fetch?: typeof fetch;
  providerChainResolver?: BedrockMantleClientOptions['providerChainResolver'];
  maxRetries?: number;
}

/**
 * Claude on Amazon Bedrock through the official Bedrock clients of the Anthropic SDK (@anthropic-ai/bedrock-sdk).
 * Same request and response shape as AnthropicProvider: streaming, tool use, structured outputs and the explicit
 * prompt-cache breakpoint all go through unchanged. Only the model id differs: each tier maps to BEDROCK_MODEL_*.
 */
export class BedrockProvider implements LLMProvider {
  readonly name = 'bedrock' as const;
  readonly config: BedrockConfig;
  private client: MessagesStreamClient;

  constructor(env: Env = process.env, overrides: BedrockClientOverrides = {}) {
    this.config = bedrockConfig(env);
    const common = {
      awsRegion: this.config.region,
      maxRetries: overrides.maxRetries ?? 3,
      ...(overrides.fetch ? { fetch: overrides.fetch } : {}),
      ...(overrides.providerChainResolver ? { providerChainResolver: overrides.providerChainResolver } : {}),
    };
    this.client = this.config.api === 'runtime'
      ? new AnthropicBedrock(common) as unknown as MessagesStreamClient
      : new AnthropicBedrockMantle(common) as unknown as MessagesStreamClient;
  }

  /**
   * The Bedrock model for a request. A Bedrock id (anthropic.*, an inference profile or an ARN) is used as given;
   * anything else (a first-party id such as claude-opus-5-5 from MODEL_* or a caller) is replaced by the tier's model.
   */
  modelFor(model: string, tier: ModelTier): string {
    return isBedrockModelId(model) ? model : this.config.models[tier];
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const model = this.modelFor(req.model, req.tier);
    return streamChat(this.client, req, buildMessageParams(req, model));
  }
}
