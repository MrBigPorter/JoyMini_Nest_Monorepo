import axios from 'axios';
import { JinaProvider } from './jina.provider';

jest.mock('axios');

const mockedAxios = axios as jest.Mocked<typeof axios>;

function createProvider(): JinaProvider {
  const config = {
    get: (key: string, defaultValue?: unknown) => {
      if (key === 'JINA_API_KEY') return 'test-key-1234';
      return defaultValue;
    },
  };
  return new JinaProvider(config as any);
}

describe('JinaProvider transient retry', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('retries once on a network error and returns the embedding', async () => {
    mockedAxios.post
      .mockRejectedValueOnce(
        Object.assign(new Error('fetch failed'), { code: 'ERR_NETWORK' }),
      )
      .mockResolvedValueOnce({
        data: {
          data: [{ embedding: [0.1, 0.2, 0.3] }],
          usage: { total_tokens: 7 },
        },
      });

    const provider = createProvider();
    const embedding = await provider.generateEmbedding('退货政策');

    expect(embedding).toEqual([0.1, 0.2, 0.3]);
    expect(mockedAxios.post.mock.calls.length).toBe(2);
  });

  it('does not retry a 4xx response', async () => {
    mockedAxios.post.mockRejectedValue(
      Object.assign(new Error('bad request'), { response: { status: 400 } }),
    );

    const provider = createProvider();
    const embedding = await provider.generateEmbedding('退货政策');

    expect(embedding).toBeNull();
    expect(mockedAxios.post.mock.calls.length).toBe(1);
  });

  it('retries a rerank call once before falling back to the caller', async () => {
    mockedAxios.post
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce({
        data: {
          results: [
            { index: 0, relevance_score: 0.2 },
            { index: 1, relevance_score: 0.9 },
          ],
          usage: { total_tokens: 12 },
        },
      });

    const provider = createProvider();
    const results = await provider.rerank('退货', ['a', 'b']);

    expect(results).toEqual([
      { index: 1, relevance_score: 0.9 },
      { index: 0, relevance_score: 0.2 },
    ]);
    expect(mockedAxios.post.mock.calls.length).toBe(2);
  });
});
