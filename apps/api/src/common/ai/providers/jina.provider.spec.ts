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

describe('JinaProvider rerank', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('does not expose embedding capability (rerank only)', () => {
    const provider = createProvider();

    expect((provider as any).generateEmbedding).toBeUndefined();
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
