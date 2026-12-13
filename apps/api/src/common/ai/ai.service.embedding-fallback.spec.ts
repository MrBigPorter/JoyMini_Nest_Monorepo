import { AiService } from './ai.service';

function createService(providers: unknown[]): AiService {
  const service = new AiService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  (service as any).providers = providers;
  return service;
}

describe('AiService.generateEmbedding fallback chain', () => {
  it('falls back to the next provider when the first returns null', async () => {
    const infinity = {
      name: 'infinity',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockResolvedValue(null),
    };
    const jina = {
      name: 'jina',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
    };
    const service = createService([infinity, jina]);

    await expect(service.generateEmbedding('退货政策')).resolves.toEqual([
      0.1, 0.2,
    ]);
    expect(infinity.generateEmbedding).toHaveBeenCalledTimes(1);
    expect(jina.generateEmbedding).toHaveBeenCalledTimes(1);
  });

  it('falls back when the first provider throws', async () => {
    const infinity = {
      name: 'infinity',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockRejectedValue(new Error('boom')),
    };
    const jina = {
      name: 'jina',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockResolvedValue([1]),
    };
    const service = createService([infinity, jina]);

    await expect(service.generateEmbedding('退货政策')).resolves.toEqual([1]);
    expect(jina.generateEmbedding).toHaveBeenCalledTimes(1);
  });

  it('returns null when every provider fails', async () => {
    const service = createService([
      {
        name: 'infinity',
        isAvailable: () => true,
        generateEmbedding: jest.fn().mockResolvedValue(null),
      },
      {
        name: 'jina',
        isAvailable: () => true,
        generateEmbedding: jest.fn().mockResolvedValue(null),
      },
    ]);

    await expect(service.generateEmbedding('退货政策')).resolves.toBeNull();
  });
});
