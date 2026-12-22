import { OpenAiService } from './openai.service.js';

const config = { get: (_key: string, fallback?: unknown) => fallback } as never;
const reply = {
  stop_reason: 'end_turn',
  content: [
    { type: 'thinking', thinking: '' },
    { type: 'text', text: '```json\n{"title":"Scheinwerfer"}\n```' },
  ],
  usage: { input_tokens: 1000, output_tokens: 200 },
};

describe('OpenAiService listing text', () => {
  const request = { systemPrompt: 's', userPrompt: 'u', jsonMode: true, listingText: true };

  it('goes to Claude Haiku 5.5 when the Anthropic key is set', async () => {
    const anthropic = { isConfigured: () => true, create: jest.fn(async () => reply) };
    const res = await new OpenAiService(config, anthropic as never).chat({ ...request, maxTokens: 800, temperature: 0.2 });

    expect(res.content).toEqual({ title: 'Scheinwerfer' });
    expect(res.model).toBe('claude-haiku-5-5');
    expect(res.estimatedCostUsd).toBeCloseTo(0.0002);
    const sent = (anthropic.create.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(sent.max_tokens).toBe(8800);
    expect(sent).not.toHaveProperty('temperature');
  });

  it('throws when the answer is cut off rather than storing half of it', async () => {
    const anthropic = { isConfigured: () => true, create: async () => ({ ...reply, stop_reason: 'max_tokens' }) };
    await expect(new OpenAiService(config, anthropic as never).chat(request)).rejects.toThrow('max_tokens');
  });
});
