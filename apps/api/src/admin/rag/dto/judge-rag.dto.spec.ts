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
});
