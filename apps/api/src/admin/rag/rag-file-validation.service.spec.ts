const mockConfig: { values: Record<string, unknown> } = { values: {} };

jest.mock('../ai-config/ai-config.runtime', () => ({
  getAiConfig: (key: string) => mockConfig.values[key],
}));

import { UnprocessableEntityException } from '@nestjs/common';
import { RagFileValidationService } from './rag-file-validation.service';

const service = new RagFileValidationService();

function file(
  originalname: string,
  buffer: Buffer,
  size = buffer.length,
): Express.Multer.File {
  return { originalname, buffer, size } as any;
}

const validPdf = Buffer.from('%PDF-1.7\n...', 'latin1');
const validMd = Buffer.from('---\ntitle: 退款\ndomain: order\n---\n正文', 'utf-8');

function expect422(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(
      (error as UnprocessableEntityException).getResponse(),
    ).toMatchObject({ code });
    return;
  }
  throw new Error(`expected 422 ${code}, but nothing was thrown`);
}

describe('RagFileValidationService', () => {
  beforeEach(() => {
    mockConfig.values = {};
  });

  it('接受合法 pdf 与 md，扩展名大小写不敏感', () => {
    expect(service.validate(file('policy.PDF', validPdf)).format).toBe('pdf');
    expect(service.validate(file('policy.MD', validMd)).format).toBe('md');
  });

  it('文本改名为 .pdf → 422 invalid_file_signature，不进入解析', () => {
    expect422(
      () => service.validate(file('fake.pdf', Buffer.from('hello'))),
      'invalid_file_signature',
    );
  });

  it('非法 UTF-8 或含 NUL 的 md → 422 invalid_text_encoding', () => {
    expect422(
      () =>
        service.validate(
          file('bad.md', Buffer.from([0xff, 0xfe, 0xfd, 0x00])),
        ),
      'invalid_text_encoding',
    );
    expect422(
      () => service.validate(file('nul.md', Buffer.from('abc\u0000def'))),
      'invalid_text_encoding',
    );
  });

  it('不支持的扩展名与超过 10MB → 始终 422（warn 模式也不放行）', () => {
    mockConfig.values = { 'ingest.validationMode': 'warn' };
    expect422(
      () => service.validate(file('note.txt', Buffer.from('hi'))),
      'unsupported_file_type',
    );
    expect422(
      () => service.validate(file('big.md', validMd, 10 * 1024 * 1024 + 1)),
      'file_too_large',
    );
  });

  it('页数超过上限 → 422，消息带上限；未超限放行', () => {
    expect(() => service.assertPdfPageLimit(200, 'reject')).not.toThrow();
    expect422(
      () => service.assertPdfPageLimit(201, 'reject'),
      'pdf_page_limit_exceeded',
    );
  });

  it('页数未知时放行，不误杀合法 PDF', () => {
    expect(() => service.assertPdfPageLimit(null, 'reject')).not.toThrow();
  });

  it('warn 模式：magic bytes、编码与页数只告警放行', () => {
    mockConfig.values = { 'ingest.validationMode': 'warn' };

    expect(service.validate(file('fake.pdf', Buffer.from('hello'))).format).toBe(
      'pdf',
    );
    expect(
      service.validate(file('bad.md', Buffer.from([0xff, 0xfe]))).format,
    ).toBe('md');
    expect(() => service.assertPdfPageLimit(999, 'warn')).not.toThrow();
  });
});
