import { describe, expect, it, vi } from 'vitest';
import { generateThreadTitle } from './aletheia-thread-title.js';

const completion = (content: string) => Response.json({ choices: [{ message: { content } }] });

describe('thread naming completion', () => {
  it('uses only the Value model when it produces a valid title', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(completion('"Paper 1: Unbeginning Energies"'));
    await expect(generateThreadTitle('Discuss Paper 1', '<think>private trace</think>My final reply', request, 'test-key'))
      .resolves.toBe('Paper 1: Unbeginning Energies');
    expect(request).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(body.model).toBe('z-ai/glm-5.3-flash');
    expect(body).not.toHaveProperty('tools');
    expect(JSON.parse(body.messages[1].content)).toEqual({ prompt: 'Discuss Paper 1', reply: 'My final reply' });
  });

  it.each(['invalid', 'unavailable', 'timeout'])('uses only DeepSeek as fallback when GLM is %s', async (failure) => {
    const request = vi.fn<typeof fetch>();
    if (failure === 'invalid') request.mockResolvedValueOnce(completion('# markdown'));
    if (failure === 'unavailable') request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    if (failure === 'timeout') request.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
    request.mockResolvedValueOnce(completion('Canonical Paper Reading'));
    await expect(generateThreadTitle('First question', 'First answer', request, 'test-key')).resolves.toBe('Canonical Paper Reading');
    expect(request.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).model))
      .toEqual(['z-ai/glm-5.3-flash', 'deepseek/deepseek-v4.1-flash-1017']);
  });

  it('returns no title when neither model yields a valid one, and does not request without both messages', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async () => completion('This title contains far too many words'));
    await expect(generateThreadTitle('Question', 'Answer', request, 'test-key')).resolves.toBeNull();
    await expect(generateThreadTitle('Question', '', request, 'test-key')).resolves.toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  });
});
