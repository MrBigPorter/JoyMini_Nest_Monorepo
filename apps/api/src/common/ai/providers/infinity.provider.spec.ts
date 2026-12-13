import axios from 'axios';
import { InfinityProvider } from './infinity.provider';

jest.mock('axios');

const mockedAxios = axios as jest.Mocked<typeof axios>;

function createProvider(): InfinityProvider {
  const config = {
    get: (key: string, defaultValue?: unknown) => {
      if (key === 'INFINITY_EMBEDDING_BASE_URL') return 'http://infinity:7997';
      return defaultValue;
    },
  };
  return new InfinityProvider(config as any);
}

describe('InfinityProvider transient retry', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('retries once when Infinity refuses the connection', async () => {
    mockedAxios.post
      .mockRejectedValueOnce(
        Object.assign(new Error('connect ECONNREFUSED'), {
          code: 'ECONNREFUSED',
        }),
      )
      .mockResolvedValueOnce({
        data: { data: [{ embedding: [1, 2, 3] }] },
      });

    const provider = createProvider();
    const embedding = await provider.generateEmbedding('实名认证');

    expect(embedding).toEqual([1, 2, 3]);
    expect(mockedAxios.post.mock.calls.length).toBe(2);
  });

  it('does not retry a 4xx response', async () => {
    mockedAxios.post.mockRejectedValue(
      Object.assign(new Error('bad request'), { response: { status: 400 } }),
    );

    const provider = createProvider();
    const embedding = await provider.generateEmbedding('实名认证');

    expect(embedding).toBeNull();
    expect(mockedAxios.post.mock.calls.length).toBe(1);
  });
});
