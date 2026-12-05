import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { env } from '../../../config/env.config.js';

export interface UploadedImageResult {
  url: string;
  filename: string;
  relativePath: string;
  mimeType: string;
  size: number;
}

const ALLOWED_MIME_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

@Injectable()
export class ImageUploadService {
  private readonly logger = new Logger(ImageUploadService.name);
  private readonly baseUploadDir = path.resolve(process.cwd(), env.UPLOADS_DIR || 'uploads');

  /**
   * Valida e persiste uma imagem enviada via multipart/form-data
   */
  async saveImage(
    file: Express.Multer.File | undefined,
    folder: 'avatars' | 'portfolio' | 'catalog' | 'requests' | 'chat' | 'disputes' = 'avatars',
  ): Promise<UploadedImageResult> {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Nenhum ficheiro de imagem foi enviado.');
    }

    const extension = ALLOWED_MIME_TYPES[file.mimetype?.toLowerCase()];
    if (!extension) {
      throw new BadRequestException(
        'Formato de imagem inválido. Apenas JPEG, PNG e WEBP são permitidos.',
      );
    }

    if (file.size > MAX_IMAGE_SIZE_BYTES) {
      throw new BadRequestException(
        'A imagem excede o tamanho máximo permitido de 5 MB.',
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
      `[UPLOAD_IMAGE] Ficheiro guardado em ${relativePath} (${file.size} bytes, ${file.mimetype})`,
    );

    return {
      url,
      filename,
      relativePath,
      mimeType: file.mimetype,
      size: file.size,
    };
  }

  /**
   * Remove silenciosamente um ficheiro local antigo caso pertença a /uploads/
   */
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
