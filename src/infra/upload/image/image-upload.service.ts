import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { env } from '../../../config/env.config.js';
import {
  CloudinaryService,
  type CloudinaryResourceInfo,
} from '../cloudinary.service.js';

export type ImageUploadFolder =
  | 'avatars'
  | 'portfolio'
  | 'catalog'
  | 'requests'
  | 'chat'
  | 'disputes'
  | 'general';

export interface UploadedImageResult {
  url: string;
  publicId: string | null;
  provider: 'cloudinary' | 'local';
  filename: string;
  relativePath: string;
  mimeType: string;
  size: number;
  format?: string;
  width?: number;
  height?: number;
}

const ALLOWED_MIME_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

@Injectable()
export class ImageUploadService {
  private readonly logger = new Logger(ImageUploadService.name);
  private readonly baseUploadDir = path.resolve(process.cwd(), env.UPLOADS_DIR || 'uploads');
  private loggedFallbackWarning = false;

  constructor(@Optional() private readonly cloudinaryService?: CloudinaryService) {}

  private validateImageFile(file: Express.Multer.File | undefined): {
    file: Express.Multer.File;
    extension: string;
  } {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Nenhum ficheiro de imagem foi enviado.');
    }

    const extension = ALLOWED_MIME_TYPES[file.mimetype?.toLowerCase()];
    if (!extension) {
      throw new BadRequestException(
        'Formato de imagem inválido. Apenas JPEG, PNG, WEBP e GIF são permitidos.',
      );
    }

    if (file.size > MAX_IMAGE_SIZE_BYTES) {
      throw new BadRequestException(
        'A imagem excede o tamanho máximo permitido de 5 MB.',
      );
    }

    return { file, extension };
  }

  /**
   * Valida e guarda uma imagem enviada via Multer (multipart/form-data) no Cloudinary.
   * Quando Cloudinary não estiver configurado em dev/test, utiliza armazenamento local como fallback.
   */
  async saveImage(
    file: Express.Multer.File | undefined,
    folder: ImageUploadFolder = 'avatars',
  ): Promise<UploadedImageResult> {
    const { file: validFile, extension } = this.validateImageFile(file);

    if (this.cloudinaryService?.isConfigured()) {
      const uploaded = await this.cloudinaryService.uploadBuffer(validFile.buffer, {
        folder,
        resourceType: 'image',
        extension,
        originalFilename: validFile.originalname,
        mimeType: validFile.mimetype,
      });

      const filename = path.basename(uploaded.publicId);

      this.logger.log(
        `[UPLOAD_IMAGE][CLOUDINARY] Imagem guardada em ${uploaded.publicId} (${uploaded.bytes} bytes, ${validFile.mimetype})`,
      );

      return {
        url: uploaded.url,
        publicId: uploaded.publicId,
        provider: 'cloudinary',
        filename,
        relativePath: uploaded.publicId,
        mimeType: validFile.mimetype,
        size: uploaded.bytes,
        format: uploaded.format || extension,
        width: uploaded.width,
        height: uploaded.height,
      };
    }

    if (!this.loggedFallbackWarning) {
      this.logger.warn(
        '[UPLOAD_IMAGE] Variáveis CLOUDINARY_* não configuradas — a usar fallback local (UPLOADS_DIR). Configure Cloudinary em produção.',
      );
      this.loggedFallbackWarning = true;
    }

    const targetDir = path.join(this.baseUploadDir, folder);
    await fs.mkdir(targetDir, { recursive: true });

    const filename = `${crypto.randomUUID()}.${extension}`;
    const absolutePath = path.join(targetDir, filename);

    await fs.writeFile(absolutePath, validFile.buffer);

    const relativePath = `/uploads/${folder}/${filename}`;
    const baseUrl = env.APP_URL.replace(/\/$/, '');
    const url = `${baseUrl}${relativePath}`;

    this.logger.log(
      `[UPLOAD_IMAGE][LOCAL] Ficheiro guardado em ${relativePath} (${validFile.size} bytes, ${validFile.mimetype})`,
    );

    return {
      url,
      publicId: null,
      provider: 'local',
      filename,
      relativePath,
      mimeType: validFile.mimetype,
      size: validFile.size,
      format: extension,
    };
  }

  /**
   * Altera (substitui) uma imagem existente: envia a nova imagem para o Cloudinary e remove a anterior
   */
  async replaceImage(
    file: Express.Multer.File | undefined,
    folder: ImageUploadFolder = 'avatars',
    oldUrl?: string | null,
  ): Promise<UploadedImageResult & { replacedUrl: string | null }> {
    const uploaded = await this.saveImage(file, folder);

    if (oldUrl && oldUrl !== uploaded.url) {
      await this.deleteImageByUrl(oldUrl);
    }

    return {
      ...uploaded,
      replacedUrl: oldUrl ?? null,
    };
  }

  /**
   * Lê os metadados e URL otimizada de uma imagem no Cloudinary
   */
  async getImageInfo(urlOrPublicId: string): Promise<CloudinaryResourceInfo> {
    if (!this.cloudinaryService) {
      throw new BadRequestException('Serviço Cloudinary não está disponível.');
    }
    return this.cloudinaryService.getResourceInfo(urlOrPublicId, 'image');
  }

  /**
   * Remove uma imagem no Cloudinary (ou ficheiro local legado em /uploads/) a partir da URL guardada na BD
   */
  async deleteImageByUrl(url?: string | null): Promise<{ deleted: boolean }> {
    if (!url) return { deleted: false };

    if (this.cloudinaryService?.extractAssetFromUrl(url)) {
      const result = await this.cloudinaryService.deleteByUrl(url);
      return { deleted: result.deleted };
    }

    const marker = '/uploads/';
    const idx = url.indexOf(marker);
    if (idx === -1) return { deleted: false };

    const relative = url.slice(idx + marker.length);
    const normalized = path.normalize(relative).replace(/^(\.\.(\/|\\|$))+/, '');
    const targetPath = path.join(this.baseUploadDir, normalized);

    if (!targetPath.startsWith(this.baseUploadDir)) return { deleted: false };

    try {
      await fs.unlink(targetPath);
      return { deleted: true };
    } catch {
      return { deleted: false };
    }
  }

  /**
   * Alias de compatibilidade: remove ficheiro no Cloudinary ou armazenamento local antigo
   */
  async deleteLocalFileByUrl(url?: string | null): Promise<void> {
    await this.deleteImageByUrl(url);
  }
}
