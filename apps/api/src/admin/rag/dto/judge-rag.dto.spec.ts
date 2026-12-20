import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { JudgeRagDto } from './judge-rag.dto';

/**
 * v5 correctness 的参照物在数据集侧限 4000 字符，
 * DTO 是第二道闸门：超长必须在校验层拒绝，不能悄悄截断。
 */
describe('JudgeRagDto expectedAnswer', () => {
  it('接受 4000 字符以内（含 4000）', async () => {
    const dto = plainToInstance(JudgeRagDto, {
      question: 'q',
      answer: 'a',
      expectedAnswer: 'x'.repeat(4000),
    });

    const errors = await validate(dto);

    expect(
      errors.filter((error) => error.property === 'expectedAnswer'),
    ).toEqual([]);
  });

  it('超过 4000 字符时校验失败', async () => {
    const dto = plainToInstance(JudgeRagDto, {
      question: 'q',
      answer: 'a',
      expectedAnswer: 'x'.repeat(4001),
    });

    const errors = await validate(dto);

    expect(errors.map((error) => error.property)).toContain('expectedAnswer');
  });

  it('optional：不传时不产生校验错误', async () => {
    const dto = plainToInstance(JudgeRagDto, { question: 'q', answer: 'a' });

    const errors = await validate(dto);

    expect(errors).toEqual([]);
  });

  it('v6 证据字段：chunkId 与 citedChunkIds 通过校验', async () => {
    const dto = plainToInstance(JudgeRagDto, {
      question: 'q',
      answer: 'a',
      expectedAnswer: 'expected',
      expectedDocIds: ['golden'],
      citedChunkIds: ['c1', 'doc:doc-1'],
      sources: [{ docId: 'refund', chunkId: 'g1', content: 'c' }],
    });

    const errors = await validate(dto);

    expect(errors).toEqual([]);
  });

  it('citedChunkIds 最多 20 条', async () => {
    const dto = plainToInstance(JudgeRagDto, {
      question: 'q',
      answer: 'a',
      citedChunkIds: Array.from({ length: 21 }, (_, i) => `c${i}`),
    });

    const errors = await validate(dto);

    expect(errors.map((error) => error.property)).toContain('citedChunkIds');
  });
});
