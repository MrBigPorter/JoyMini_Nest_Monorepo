import {
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { getAiConfig } from '../ai-config/ai-config.runtime';

/** 允许入库的扩展名（小写，大小写不敏感比较） */
const ALLOWED_EXTENSIONS = ['md', 'pdf'] as const;
export type RagFileFormat = (typeof ALLOWED_EXTENSIONS)[number];

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const PDF_MAGIC = '%PDF-';
const DEFAULT_MAX_PDF_PAGES = 200;
const DEFAULT_VALIDATION_MODE = 'reject';

export type RagValidationMode = 'reject' | 'warn';

export interface RagFileValidationResult {
  format: RagFileFormat;
  mode: RagValidationMode;
}

/**
 * 上传文件真实性校验。
 *
 * 只按扩展名选 extractor 不够：把图片改名成 .pdf 也能进到 pdf-parse，
 * 解析失败后运营只知道「传失败」，不知道是自己传错了还是系统坏了。
 * 这里在解析前做四件可解释的检查：
 *   1. 扩展名白名单（大小写不敏感）
 *   2. 10MB 上限（controller pipe 之外再兜一层，service 调用方也能受益）
 *   3. PDF magic bytes `%PDF-`
 *   4. Markdown 必须是合法 UTF-8 且不含 NUL
 *
 * 页数上限依赖解析结果，由 `assertPdfPageLimit()` 在解析后、写库前调用。
 * `ingest.validationMode=warn` 时 3/4/页数检查降级为警告；扩展名与大小
 * 始终拒绝（没有 extractor 能处理，也没有安全的降级路径）。
 */
@Injectable()
export class RagFileValidationService {
  private readonly logger = new Logger(RagFileValidationService.name);

  /** 解析前校验：返回格式与当前模式，供后续解析与页数检查复用。 */
  validate(file: Express.Multer.File): RagFileValidationResult {
    const mode = this.validationMode();
    const extension = this.extensionOf(file.originalname);

    if (!this.isAllowed(extension)) {
      throw this.reject(
        'unsupported_file_type',
        `Unsupported file type: ${file.originalname}. Supported: .md, .pdf`,
      );
    }

    const size = Math.max(file.buffer?.length ?? 0, file.size ?? 0);
    if (size > MAX_FILE_BYTES) {
      throw this.reject(
        'file_too_large',
        `File exceeds the 10MB limit (${size} bytes)`,
      );
    }

    if (extension === 'pdf') {
      this.assertPdfSignature(file.buffer, mode);
    } else {
      this.assertMarkdownEncoding(file.buffer, mode);
    }

    return { format: extension, mode };
  }

  /**
   * 解析后校验 PDF 页数上限。
   * 解析器读不出页数（null/0）时放行：不能因为元数据缺失误杀合法文件。
   */
  assertPdfPageLimit(
    pageCount: number | null | undefined,
    mode: RagValidationMode,
  ): void {
    if (pageCount == null || pageCount <= 0) {
      this.logger.warn('PDF parser returned no page count; skip page limit');
      return;
    }

    const maxPages = this.maxPdfPages();
    if (pageCount <= maxPages) return;

    const message = `PDF has ${pageCount} pages; limit is ${maxPages}`;
    if (mode === 'warn') {
      this.logger.warn(`[validation:warn] ${message}`);
      return;
    }
    throw this.reject('pdf_page_limit_exceeded', message);
  }

  private extensionOf(filename: string): string {
    const match = /\.([^.]+)$/.exec(filename.toLowerCase());
    return match?.[1] ?? '';
  }

  private isAllowed(extension: string): extension is RagFileFormat {
    return (ALLOWED_EXTENSIONS as readonly string[]).includes(extension);
  }

  private assertPdfSignature(
    buffer: Buffer | undefined,
    mode: RagValidationMode,
  ): void {
    const head = buffer
      ? buffer.subarray(0, PDF_MAGIC.length).toString('latin1')
      : '';
    if (head === PDF_MAGIC) return;

    const message =
      'File extension is .pdf but content is not a PDF (%PDF- signature missing)';
    if (mode === 'warn') {
      this.logger.warn(`[validation:warn] ${message}`);
      return;
    }
    throw this.reject('invalid_file_signature', message);
  }

  private assertMarkdownEncoding(
    buffer: Buffer | undefined,
    mode: RagValidationMode,
  ): void {
    if (!buffer) return;

    let problem: string | null = null;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      if (text.includes('\u0000')) problem = 'Markdown contains NUL bytes';
    } catch {
      problem = 'Markdown is not valid UTF-8';
    }
    if (!problem) return;

    if (mode === 'warn') {
      this.logger.warn(`[validation:warn] ${problem}`);
      return;
    }
    throw this.reject('invalid_text_encoding', problem);
  }

  private validationMode(): RagValidationMode {
    const configured = getAiConfig('ingest.validationMode');
    return configured === 'warn' ? 'warn' : DEFAULT_VALIDATION_MODE;
  }

  private maxPdfPages(): number {
    const configured = getAiConfig('ingest.maxPdfPages');
    return typeof configured === 'number' && configured > 0
      ? configured
      : DEFAULT_MAX_PDF_PAGES;
  }

  private reject(code: string, message: string): UnprocessableEntityException {
    return new UnprocessableEntityException({ code, message });
  }
}
