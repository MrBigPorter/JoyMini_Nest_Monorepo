import { buildMemoryKeyPrompt } from './memory-key-prompt';
import {
  cloneDefaultMemoryKeySchema,
  DEFAULT_MEMORY_KEY_SCHEMA,
} from './memory-key-schema';

describe('memory-key-prompt', () => {
  it('默认 schema 输出全部 5 个核心键与说明', () => {
    const prompt = buildMemoryKeyPrompt(cloneDefaultMemoryKeySchema());

    expect(prompt).toContain('只能使用下列 kind.key');
    expect(prompt).toContain(
      '- preference.addressAs（称呼）：用户希望被如何称呼',
    );
    expect(prompt).toContain('例：叫我小王 / 叫我一声姐就行');
    expect(
      prompt
        .split('\n')
        .filter((line) => line.startsWith('- ')),
    ).toHaveLength(5);
  });

  it('空数组表示自由抽取，不输出字典段', () => {
    expect(buildMemoryKeyPrompt([])).toBe('');
  });

  it('停用键不进入字典', () => {
    const schema = cloneDefaultMemoryKeySchema().map((def) =>
      def.key === 'city' ? { ...def, enabled: false } : def,
    );
    const prompt = buildMemoryKeyPrompt(schema);

    expect(prompt).not.toContain('fact.city');
    expect(prompt).toContain('fact.name');
  });

  it('全部停用时不输出字典段', () => {
    const schema = DEFAULT_MEMORY_KEY_SCHEMA.map((def) => ({
      ...def,
      enabled: false,
    }));
    expect(buildMemoryKeyPrompt(schema)).toBe('');
  });

  it('自定义 key 的 label / description / examples 都进入字典', () => {
    const prompt = buildMemoryKeyPrompt([
      {
        kind: 'preference',
        key: 'nickname',
        label: '昵称',
        description: '用户希望被称呼的昵称。',
        examples: ['叫我小王'],
        core: true,
        enabled: true,
      },
    ]);

    expect(prompt).toContain(
      '- preference.nickname（昵称）：用户希望被称呼的昵称；例：叫我小王',
    );
  });

  it('有示例时去掉说明句末标点，不出现「。；」', () => {
    const prompt = buildMemoryKeyPrompt([
      {
        kind: 'fact',
        key: 'city',
        label: '城市',
        description: '用户所在或来自的城市。',
        examples: ['我在杭州'],
        core: true,
        enabled: true,
      },
    ]);

    expect(prompt).toContain('用户所在或来自的城市；例：我在杭州');
    expect(prompt).not.toContain('。；');
  });

  it('没有示例时保留说明原样', () => {
    const prompt = buildMemoryKeyPrompt([
      {
        kind: 'fact',
        key: 'city',
        label: '城市',
        description: '用户所在或来自的城市。',
        examples: [],
        core: true,
        enabled: true,
      },
    ]);

    expect(prompt).toContain('用户所在或来自的城市。');
  });
});
