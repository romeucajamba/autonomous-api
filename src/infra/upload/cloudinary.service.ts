import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  v2 as cloudinary,
  type UploadApiOptions,
  type UploadApiResponse,
} from 'cloudinary';
import { env } from '../../config/env.config.js';

export type CloudinaryResourceType = 'image' | 'raw' | 'video';

export interface CloudinaryUploadOptions {
  folder: string;
  resourceType?: 'image' | 'raw' | 'video' | 'auto';
  publicId?: string;
  overwrite?: boolean;
  extension?: string;
  originalFilename?: string;
  mimeType?: string;
}

export interface CloudinaryUploadResult {
  url: string;
  publicId: string;
  resourceType: CloudinaryResourceType;
  format: string;
  bytes: number;
  width?: number;
  height?: number;
  folder: string;
  createdAt?: string;
}

export interface CloudinaryResourceInfo {
  url: string;
  publicId: string;
  resourceType: CloudinaryResourceType;
  format: string;
  bytes: number;
  width?: number;
  height?: number;
  folder?: string;
  createdAt?: string;
  optimizedUrl?: string;
}

export interface CloudinaryDeleteResult {
  deleted: boolean;
  result: string;
  publicId: string | null;
  resourceType: CloudinaryResourceType | null;
}

export interface ParsedCloudinaryAsset {
  cloudName: string;
  resourceType: CloudinaryResourceType;
  publicId: string;
}

@Injectable()
export class CloudinaryService {
  private readonly logger = new Logger(CloudinaryService.name);
  private configuredSignature = '';

  private getConfig() {
    return {
      cloudName: (process.env.CLOUDINARY_CLOUD_NAME ?? env.CLOUDINARY_CLOUD_NAME ?? '').trim(),
      apiKey: (process.env.CLOUDINARY_API_KEY ?? env.CLOUDINARY_API_KEY ?? '').trim(),
      apiSecret: (process.env.CLOUDINARY_API_SECRET ?? env.CLOUDINARY_API_SECRET ?? '').trim(),
      baseFolder: (
        process.env.CLOUDINARY_BASE_FOLDER ??
        env.CLOUDINARY_BASE_FOLDER ??
        'autonomous'
      )
        .trim()
        .replace(/^\/+|\/+$/g, ''),
    };
  }

  /**
   * Indica se as credenciais do Cloudinary estão configuradas no ambiente
   */
  isConfigured(): boolean {
    const { cloudName, apiKey, apiSecret } = this.getConfig();
    return Boolean(cloudName && apiKey && apiSecret);
  }

  /**
   * Garante a inicialização do SDK Cloudinary com as credenciais atuais
   */
  private ensureConfigured(): { cloudName: string; baseFolder: string } {
    const { cloudName, apiKey, apiSecret, baseFolder } = this.getConfig();
    if (!cloudName || !apiKey || !apiSecret) {
      throw new InternalServerErrorException(
        'Cloudinary não está configurado. Defina CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY e CLOUDINARY_API_SECRET no ambiente.',
      );
    }

    const signature = `${cloudName}:${apiKey}:${apiSecret.slice(0, 4)}`;
    if (this.configuredSignature !== signature) {
      cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
        secure: true,
      });
      this.configuredSignature = signature;
    }

    return { cloudName, baseFolder: baseFolder || 'autonomous' };
  }

  /**
   * Extrai resourceType e public_id a partir de uma URL oficial do Cloudinary.
   * Suporta transformações opcionais, versão (/v123456/), imagens e ficheiros raw (PDF/DOC/DOCX).
   */
  extractAssetFromUrl(url?: string | null): ParsedCloudinaryAsset | null {
    if (!url || typeof url !== 'string') return null;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url.trim());
    } catch {
      return null;
    }

    if (!parsedUrl.hostname.toLowerCase().includes('cloudinary.com')) {
      return null;
    }

    const segments = parsedUrl.pathname.split('/').filter(Boolean);
    // Estrutura padrão: /<cloud_name>/<resource_type>/<delivery_type>/[transforms...]/[v123456]/<public_id>[.ext]
    const uploadIdx = segments.findIndex((seg) =>
      ['upload', 'authenticated', 'private'].includes(seg),
    );
    if (uploadIdx < 2 || uploadIdx >= segments.length - 1) {
      return null;
    }

    const cloudName = segments[uploadIdx - 2];
    const rawResourceType = segments[uploadIdx - 1];
    if (
      rawResourceType !== 'image' &&
      rawResourceType !== 'raw' &&
      rawResourceType !== 'video'
    ) {
      return null;
    }

    const afterUpload = segments.slice(uploadIdx + 1);
    const versionIdx = afterUpload.findIndex((seg) => /^v\d+$/.test(seg));
    const publicIdSegments =
      versionIdx >= 0
        ? afterUpload.slice(versionIdx + 1)
        : afterUpload.filter((seg, idx) => !(idx === 0 && seg.includes('_') && seg.includes(',')));

    if (publicIdSegments.length === 0) {
      return null;
    }

    const joined = decodeURIComponent(publicIdSegments.join('/'));
    // Para ficheiros 'raw' (ex.: PDF, DOCX), o Cloudinary mantém a extensão no public_id;
    // para 'image' e 'video', o public_id não inclui a extensão final.
    const publicId =
      rawResourceType === 'raw' ? joined : joined.replace(/\.[^./]+$/, '');

    if (!publicId) return null;

    return {
      cloudName,
      resourceType: rawResourceType,
      publicId,
    };
  }

  /**
   * Faz upload (guardar) de um Buffer recebido via Multer diretamente para o Cloudinary via stream
   */
  async uploadBuffer(
    buffer: Buffer,
    options: CloudinaryUploadOptions,
  ): Promise<CloudinaryUploadResult> {
    if (!buffer || buffer.length === 0) {
      throw new BadRequestException('O conteúdo do ficheiro enviado está vazio.');
    }

    const { baseFolder } = this.ensureConfigured();
    const sanitizedFolder = options.folder.replace(/^\/+|\/+$/g, '');
    const fullFolder = sanitizedFolder ? `${baseFolder}/${sanitizedFolder}` : baseFolder;
    const resourceType = options.resourceType || 'auto';

    const generatedId = crypto.randomUUID();
    const cleanExt = options.extension?.replace(/^\./, '').toLowerCase();
    const publicId =
      options.publicId ||
      (resourceType === 'raw' && cleanExt ? `${generatedId}.${cleanExt}` : generatedId);

    const uploadOptions: UploadApiOptions = {
      folder: options.publicId ? undefined : fullFolder,
      public_id: publicId,
      resource_type: resourceType,
      overwrite: options.overwrite ?? false,
      invalidate: options.overwrite ?? false,
      unique_filename: false,
      use_filename: false,
    };

    const response = await new Promise<UploadApiResponse>((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        uploadOptions,
        (error, result) => {
          if (error) {
            return reject(error);
          }
          if (!result) {
            return reject(new Error('Resposta vazia devolvida pelo Cloudinary.'));
          }
          resolve(result);
        },
      );

      Readable.from(buffer).pipe(uploadStream);
    }).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`[CLOUDINARY_UPLOAD_ERROR] Falha ao enviar ficheiro: ${message}`);
      throw new InternalServerErrorException(
        `Falha ao guardar o ficheiro no Cloudinary: ${message}`,
      );
    });

    const resolvedResourceType: CloudinaryResourceType =
      response.resource_type === 'raw' || response.resource_type === 'video'
        ? response.resource_type
        : 'image';

    this.logger.log(
      `[CLOUDINARY_UPLOAD] Ficheiro guardado em ${response.public_id} (${response.bytes} bytes, ${resolvedResourceType})`,
    );

    return {
      url: response.secure_url,
      publicId: response.public_id,
      resourceType: resolvedResourceType,
      format: response.format || cleanExt || '',
      bytes: response.bytes ?? buffer.length,
      width: response.width,
      height: response.height,
      folder: fullFolder,
      createdAt: response.created_at,
    };
  }

  /**
   * Lê os metadados de um ficheiro guardado no Cloudinary a partir da URL ou do public_id
   */
  async getResourceInfo(
    urlOrPublicId: string,
    resourceType?: CloudinaryResourceType,
  ): Promise<CloudinaryResourceInfo> {
    if (!urlOrPublicId || !urlOrPublicId.trim()) {
      throw new BadRequestException('Informe a URL ou o publicId do ficheiro a consultar.');
    }

    this.ensureConfigured();

    const parsed = this.extractAssetFromUrl(urlOrPublicId);
    const targetPublicId = parsed ? parsed.publicId : urlOrPublicId.trim();
    const candidates: CloudinaryResourceType[] = resourceType
      ? [resourceType]
      : parsed
        ? [parsed.resourceType]
        : ['image', 'raw'];

    let lastError: unknown;
    for (const candidateType of candidates) {
      try {
        const resource = (await cloudinary.api.resource(targetPublicId, {
          resource_type: candidateType,
        })) as Record<string, any>;

        const resolvedType: CloudinaryResourceType =
          resource.resource_type === 'raw' || resource.resource_type === 'video'
            ? resource.resource_type
            : 'image';

        return {
          url: resource.secure_url,
          publicId: resource.public_id,
          resourceType: resolvedType,
          format: resource.format || '',
          bytes: Number(resource.bytes ?? 0),
          width: resource.width,
          height: resource.height,
          folder: resource.asset_folder || resource.folder,
          createdAt: resource.created_at,
          optimizedUrl:
            resolvedType === 'image'
              ? this.buildDeliveryUrl(resource.public_id, {
                  resourceType: 'image',
                  quality: 'auto',
                  format: 'auto',
                })
              : resource.secure_url,
        };
      } catch (err: any) {
        lastError = err;
        const httpCode = err?.error?.http_code ?? err?.http_code;
        if (httpCode !== 404) {
          break;
        }
      }
    }

    const httpCode = (lastError as any)?.error?.http_code ?? (lastError as any)?.http_code;
    if (httpCode === 404) {
      throw new NotFoundException('Ficheiro não encontrado no Cloudinary.');
    }

    const message =
      (lastError as any)?.error?.message ||
      (lastError instanceof Error ? lastError.message : 'Erro desconhecido');
    throw new InternalServerErrorException(
      `Falha ao consultar metadados do ficheiro no Cloudinary: ${message}`,
    );
  }

  /**
   * Gera uma URL HTTPS de entrega/transformação do Cloudinary para leitura otimizada
   */
  buildDeliveryUrl(
    urlOrPublicId: string,
    options?: {
      resourceType?: CloudinaryResourceType;
      width?: number;
      height?: number;
      crop?: string;
      quality?: string;
      format?: string;
    },
  ): string {
    this.ensureConfigured();
    const parsed = this.extractAssetFromUrl(urlOrPublicId);
    const publicId = parsed ? parsed.publicId : urlOrPublicId.trim();
    const resourceType = options?.resourceType || parsed?.resourceType || 'image';

    return cloudinary.url(publicId, {
      secure: true,
      resource_type: resourceType,
      width: options?.width,
      height: options?.height,
      crop: options?.crop,
      quality: options?.quality,
      fetch_format: options?.format,
    });
  }

  /**
   * Apaga um ficheiro no Cloudinary pelo seu public_id
   */
  async deleteByPublicId(
    publicId: string,
    resourceType: CloudinaryResourceType = 'image',
  ): Promise<CloudinaryDeleteResult> {
    if (!publicId || !publicId.trim()) {
      throw new BadRequestException('Informe o publicId do ficheiro a remover.');
    }

    this.ensureConfigured();

    try {
      const response = (await cloudinary.uploader.destroy(publicId.trim(), {
        resource_type: resourceType,
        invalidate: true,
      })) as { result?: string };

      const result = response?.result || 'unknown';
      const deleted = result === 'ok';

      this.logger.log(
        `[CLOUDINARY_DELETE] publicId=${publicId} (${resourceType}) -> result=${result}`,
      );

      return {
        deleted,
        result,
        publicId: publicId.trim(),
        resourceType,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `[CLOUDINARY_DELETE_WARN] Falha ao apagar publicId=${publicId}: ${message}`,
      );
      return {
        deleted: false,
        result: 'error',
        publicId: publicId.trim(),
        resourceType,
      };
    }
  }

  /**
   * Apaga um ficheiro no Cloudinary a partir da sua URL guardada na base de dados
   */
  async deleteByUrl(url?: string | null): Promise<CloudinaryDeleteResult> {
    if (!url) {
      return {
        deleted: false,
        result: 'empty_url',
        publicId: null,
        resourceType: null,
      };
    }

    const parsed = this.extractAssetFromUrl(url);
    if (!parsed) {
      return {
        deleted: false,
        result: 'not_cloudinary_url',
        publicId: null,
        resourceType: null,
      };
    }

    if (!this.isConfigured()) {
      this.logger.warn(
        `[CLOUDINARY_DELETE_SKIP] Cloudinary não configurado; remoção ignorada para ${parsed.publicId}`,
      );
      return {
        deleted: false,
        result: 'not_configured',
        publicId: parsed.publicId,
        resourceType: parsed.resourceType,
      };
    }

    return this.deleteByPublicId(parsed.publicId, parsed.resourceType);
  }

  /**
   * Altera (substitui) um ficheiro no Cloudinary:
   * faz upload do novo ficheiro primeiro e apaga o ficheiro anterior com segurança.
   */
  async replaceByUrl(
    buffer: Buffer,
    oldUrl: string | null | undefined,
    options: CloudinaryUploadOptions,
  ): Promise<CloudinaryUploadResult & { replacedUrl: string | null; previousDeleted: boolean }> {
    const uploaded = await this.uploadBuffer(buffer, options);

    let previousDeleted = false;
    if (oldUrl && oldUrl !== uploaded.url) {
      const deletion = await this.deleteByUrl(oldUrl);
      previousDeleted = deletion.deleted;
    }

    return {
      ...uploaded,
      replacedUrl: oldUrl ?? null,
      previousDeleted,
    };
  }
}
