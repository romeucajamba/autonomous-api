import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { env } from '../../../config/env.config.js';
import {
  CloudinaryService,
  type CloudinaryResourceInfo,
} from '../cloudinary.service.js';

export type DocumentUploadFolder =
  | 'documents'
  | 'certificates'
  | 'verifications'
  | 'disputes'
  | 'invoices';

export interface UploadedDocumentResult {
  url: string;
  publicId: string | null;
  provider: 'cloudinary' | 'local';
  filename: string;
  relativePath: string;
  mimeType: string;
  size: number;
  format?: string;
}

const ALLOWED_DOCUMENT_MIMES: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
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
  private loggedFallbackWarning = false;

  constructor(@Optional() private readonly cloudinaryService?: CloudinaryService) {}

  private validateDocumentFile(file: Express.Multer.File | undefined): {
    file: Express.Multer.File;
    extension: string;
  } {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Nenhum ficheiro de documento foi enviado.');
    }

    const extension = ALLOWED_DOCUMENT_MIMES[file.mimetype?.toLowerCase()];
    if (!extension) {
      throw new BadRequestException(
        'Formato de documento inválido. Apenas PDF, DOC, DOCX, JPEG, PNG e WEBP são permitidos.',
      );
    }

    if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
      throw new BadRequestException(
        'O documento excede o tamanho máximo permitido de 10 MB.',
      );
    }

    return { file, extension };
  }

  /**
   * Valida e guarda um documento (PDF, DOC, DOCX, JPEG, PNG, WEBP até 10 MB) no Cloudinary via Multer.
   * A URL segura devolvida pelo Cloudinary deve ser persistida na base de dados.
   */
  async saveDocument(
    file: Express.Multer.File | undefined,
    folder: DocumentUploadFolder = 'documents',
  ): Promise<UploadedDocumentResult> {
    const { file: validFile, extension } = this.validateDocumentFile(file);

    if (this.cloudinaryService?.isConfigured()) {
      const isImageDoc = validFile.mimetype.toLowerCase().startsWith('image/');
      const uploaded = await this.cloudinaryService.uploadBuffer(validFile.buffer, {
        folder,
        resourceType: isImageDoc ? 'image' : 'raw',
        extension,
        originalFilename: validFile.originalname,
        mimeType: validFile.mimetype,
      });

      const filename = path.basename(uploaded.publicId);

      this.logger.log(
        `[UPLOAD_DOCUMENT][CLOUDINARY] Documento guardado em ${uploaded.publicId} (${uploaded.bytes} bytes, ${validFile.mimetype})`,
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
      };
    }

    if (!this.loggedFallbackWarning) {
      this.logger.warn(
        '[UPLOAD_DOCUMENT] Variáveis CLOUDINARY_* não configuradas — a usar fallback local (UPLOADS_DIR). Configure Cloudinary em produção.',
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
      `[UPLOAD_DOCUMENT][LOCAL] Documento guardado em ${relativePath} (${validFile.size} bytes, ${validFile.mimetype})`,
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
   * Altera (substitui) um documento existente no Cloudinary e remove o anterior
   */
  async replaceDocument(
    file: Express.Multer.File | undefined,
    folder: DocumentUploadFolder = 'documents',
    oldUrl?: string | null,
  ): Promise<UploadedDocumentResult & { replacedUrl: string | null }> {
    const uploaded = await this.saveDocument(file, folder);

    if (oldUrl && oldUrl !== uploaded.url) {
      await this.deleteDocumentByUrl(oldUrl);
    }

    return {
      ...uploaded,
      replacedUrl: oldUrl ?? null,
    };
  }

  /**
   * Lê os metadados de um documento no Cloudinary (por URL ou publicId)
   */
  async getDocumentInfo(urlOrPublicId: string): Promise<CloudinaryResourceInfo> {
    if (!this.cloudinaryService) {
      throw new BadRequestException('Serviço Cloudinary não está disponível.');
    }
    return this.cloudinaryService.getResourceInfo(urlOrPublicId);
  }

  /**
   * Apaga um documento no Cloudinary (ou ficheiro local legado) a partir da URL
   */
  async deleteDocumentByUrl(url?: string | null): Promise<{ deleted: boolean }> {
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
   * Alias de compatibilidade: remove documento no Cloudinary ou armazenamento local antigo
   */
  async deleteLocalFileByUrl(url?: string | null): Promise<void> {
    await this.deleteDocumentByUrl(url);
  }
}
