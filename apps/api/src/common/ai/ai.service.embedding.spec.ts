import { AiService } from './ai.service';

function createService(infinity: unknown, jina?: unknown): AiService {
  const jinaProvider = jina ?? {
    name: 'jina',
    isAvailable: () => true,
    generateEmbedding: jest.fn(),
  };
  const service = new AiService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    jinaProvider as any,
    infinity as any,
    {} as any,
    {} as any,
  );
  (service as any).providers = [infinity, jinaProvider];
  return service;
}

describe('AiService.generateEmbedding (bge-m3 only)', () => {
  it('uses InfinityProvider and returns its embedding', async () => {
    const infinity = {
      name: 'infinity',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
    };
    const jina = {
      name: 'jina',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockResolvedValue([9, 9]),
    };
    const service = createService(infinity, jina);

    await expect(service.generateEmbedding('退货政策')).resolves.toEqual([
      0.1, 0.2,
    ]);
    expect(infinity.generateEmbedding).toHaveBeenCalledTimes(1);
    expect(jina.generateEmbedding).not.toHaveBeenCalled();
  });

  it('returns null without falling back when InfinityProvider is unavailable', async () => {
    const infinity = {
      name: 'infinity',
      isAvailable: () => false,
      generateEmbedding: jest.fn(),
    };
    const jina = {
      name: 'jina',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockResolvedValue([9, 9]),
    };
    const service = createService(infinity, jina);

    await expect(service.generateEmbedding('退货政策')).resolves.toBeNull();
    expect(infinity.generateEmbedding).not.toHaveBeenCalled();
    expect(jina.generateEmbedding).not.toHaveBeenCalled();
  });

  it('returns null without falling back when InfinityProvider returns null', async () => {
    const infinity = {
      name: 'infinity',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockResolvedValue(null),
    };
    const jina = {
      name: 'jina',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockResolvedValue([9, 9]),
    };
    const service = createService(infinity, jina);

    await expect(service.generateEmbedding('退货政策')).resolves.toBeNull();
    expect(infinity.generateEmbedding).toHaveBeenCalledTimes(1);
    expect(jina.generateEmbedding).not.toHaveBeenCalled();
  });

  it('returns null without falling back when InfinityProvider throws', async () => {
    const infinity = {
      name: 'infinity',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockRejectedValue(new Error('boom')),
    };
    const jina = {
      name: 'jina',
      isAvailable: () => true,
      generateEmbedding: jest.fn().mockResolvedValue([9, 9]),
    };
    const service = createService(infinity, jina);

    await expect(service.generateEmbedding('退货政策')).resolves.toBeNull();
    expect(infinity.generateEmbedding).toHaveBeenCalledTimes(1);
    expect(jina.generateEmbedding).not.toHaveBeenCalled();
  });
});
