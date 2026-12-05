import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { env } from '../../../config/env.config.js';

export interface UploadedDocumentResult {
  url: string;
  filename: string;
  relativePath: string;
  mimeType: string;
  size: number;
}

const ALLOWED_DOCUMENT_MIMES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const MAX_DOCUMENT_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

@Injectable()
export class DocumentUploadService {
  private readonly logger = new Logger(DocumentUploadService.name);
  private readonly baseUploadDir = path.resolve(process.cwd(), env.UPLOADS_DIR || 'uploads');

  /**
   * Valida e persiste um documento de identificação, certificação ou registo criminal (PDF/JPEG/PNG/WEBP até 10 MB)
   */
  async saveDocument(
    file: Express.Multer.File | undefined,
    folder: 'documents' | 'certificates' | 'verifications' | 'disputes' = 'documents',
  ): Promise<UploadedDocumentResult> {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Nenhum ficheiro de documento foi enviado.');
    }

    const extension = ALLOWED_DOCUMENT_MIMES[file.mimetype?.toLowerCase()];
    if (!extension) {
      throw new BadRequestException(
        'Formato de documento inválido. Apenas PDF, JPEG, PNG e WEBP são permitidos.',
      );
    }

    if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
      throw new BadRequestException(
        'O documento excede o tamanho máximo permitido de 10 MB.',
      );
    }

    const targetDir = path.join(this.baseUploadDir, folder);
    await fs.mkdir(targetDir, { recursive: true });

    const filename = `${crypto.randomUUID()}.${extension}`;
    const absolutePath = path.join(targetDir, filename);

    await fs.writeFile(absolutePath, file.buffer);

    const relativePath = `/uploads/${folder}/${filename}`;
    const baseUrl = env.APP_URL.replace(/\/$/, '');
    const url = `${baseUrl}${relativePath}`;

    this.logger.log(
      `[UPLOAD_DOCUMENT] Documento guardado em ${relativePath} (${file.size} bytes, ${file.mimetype})`,
    );

    return {
      url,
      filename,
      relativePath,
      mimeType: file.mimetype,
      size: file.size,
    };
  }

  async deleteLocalFileByUrl(url?: string | null): Promise<void> {
    if (!url) return;
    const marker = '/uploads/';
    const idx = url.indexOf(marker);
    if (idx === -1) return;

    const relative = url.slice(idx + marker.length);
    const normalized = path.normalize(relative).replace(/^(\.\.(\/|\\|$))+/, '');
    const targetPath = path.join(this.baseUploadDir, normalized);

    if (!targetPath.startsWith(this.baseUploadDir)) return;

    try {
      await fs.unlink(targetPath);
    } catch {
      // Ignora se já não existir
    }
  }
}
