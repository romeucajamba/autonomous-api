import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryService } from './cloudinary.service.js';
import { ImageUploadService } from './image/image-upload.service.js';
import { DocumentUploadService } from './doc/document-upload.service.js';

function createMockMulterFile(overrides: Partial<Express.Multer.File> = {}): Express.Multer.File {
  const buffer = overrides.buffer ?? Buffer.from('mock-binary-content');
  return {
    fieldname: 'file',
    originalname: 'foto-perfil.png',
    encoding: '7bit',
    mimetype: 'image/png',
    size: buffer.length,
    buffer,
    stream: undefined as any,
    destination: '',
    filename: '',
    path: '',
    ...overrides,
  };
}

describe('Cloudinary Upload Layer (Guardar, Ler, Alterar, Apagar)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.CLOUDINARY_CLOUD_NAME = 'autonomous-cloud';
    process.env.CLOUDINARY_API_KEY = 'test-api-key';
    process.env.CLOUDINARY_API_SECRET = 'test-api-secret';
    process.env.CLOUDINARY_BASE_FOLDER = 'autonomous';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('CloudinaryService', () => {
    it('deve extrair corretamente publicId e resourceType de URLs Cloudinary (imagem, transformada e raw PDF)', () => {
      const service = new CloudinaryService();

      expect(
        service.extractAssetFromUrl(
          'https://res.cloudinary.com/autonomous-cloud/image/upload/v1740000000/autonomous/avatars/abc-123.webp',
        ),
      ).toEqual({
        cloudName: 'autonomous-cloud',
        resourceType: 'image',
        publicId: 'autonomous/avatars/abc-123',
      });

      expect(
        service.extractAssetFromUrl(
          'https://res.cloudinary.com/autonomous-cloud/image/upload/c_fill,w_400,q_auto/v1740000000/autonomous/portfolio/foto-1.jpg',
        ),
      ).toEqual({
        cloudName: 'autonomous-cloud',
        resourceType: 'image',
        publicId: 'autonomous/portfolio/foto-1',
      });

      expect(
        service.extractAssetFromUrl(
          'https://res.cloudinary.com/autonomous-cloud/raw/upload/v1740000000/autonomous/certificates/cert-99.pdf',
        ),
      ).toEqual({
        cloudName: 'autonomous-cloud',
        resourceType: 'raw',
        publicId: 'autonomous/certificates/cert-99.pdf',
      });

      expect(service.extractAssetFromUrl('http://localhost:3000/uploads/avatars/a.jpg')).toBeNull();
      expect(service.extractAssetFromUrl('not-a-url')).toBeNull();
    });

    it('deve fazer upload via stream (guardar) e devolver URL segura + metadados', async () => {
      const service = new CloudinaryService();

      vi.spyOn(cloudinary, 'config').mockReturnValue({} as any);
      vi.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(((
        options: any,
        callback: any,
      ) => {
        const writable = new Writable({
          write(_chunk, _enc, next) {
            next();
          },
          final(done) {
            callback(null, {
              secure_url:
                'https://res.cloudinary.com/autonomous-cloud/image/upload/v1740000000/autonomous/avatars/mock-id.png',
              public_id: `${options.folder}/${options.public_id}`,
              resource_type: 'image',
              format: 'png',
              bytes: 1234,
              width: 800,
              height: 600,
              created_at: '2026-12-05T12:00:00Z',
            });
            done();
          },
        });
        return writable as any;
      }) as any);

      const res = await service.uploadBuffer(Buffer.from('image-bytes'), {
        folder: 'avatars',
        resourceType: 'image',
        extension: 'png',
      });

      expect(res.url).toContain('https://res.cloudinary.com/autonomous-cloud/image/upload/');
      expect(res.publicId).toContain('autonomous/avatars/');
      expect(res.resourceType).toBe('image');
      expect(res.bytes).toBe(1234);
      expect(res.width).toBe(800);
      expect(res.height).toBe(600);
    });

    it('deve ler metadados de um ficheiro no Cloudinary e lançar 404 se não existir', async () => {
      const service = new CloudinaryService();
      vi.spyOn(cloudinary, 'config').mockReturnValue({} as any);
      vi.spyOn(cloudinary, 'url').mockReturnValue(
        'https://res.cloudinary.com/autonomous-cloud/image/upload/q_auto,f_auto/autonomous/avatars/abc',
      );

      const resourceSpy = vi.spyOn(cloudinary.api, 'resource').mockResolvedValueOnce({
        secure_url:
          'https://res.cloudinary.com/autonomous-cloud/image/upload/v1740000000/autonomous/avatars/abc.webp',
        public_id: 'autonomous/avatars/abc',
        resource_type: 'image',
        format: 'webp',
        bytes: 4096,
        width: 512,
        height: 512,
        created_at: '2026-12-05T12:00:00Z',
      } as any);

      const info = await service.getResourceInfo(
        'https://res.cloudinary.com/autonomous-cloud/image/upload/v1740000000/autonomous/avatars/abc.webp',
      );
      expect(resourceSpy).toHaveBeenCalledWith('autonomous/avatars/abc', {
        resource_type: 'image',
      });
      expect(info.publicId).toBe('autonomous/avatars/abc');
      expect(info.bytes).toBe(4096);
      expect(info.optimizedUrl).toContain('q_auto');

      resourceSpy.mockRejectedValueOnce({ error: { http_code: 404, message: 'Not Found' } });
      await expect(
        service.getResourceInfo('autonomous/avatars/inexistente', 'image'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('deve apagar ficheiro no Cloudinary por URL preservando resource_type (image e raw)', async () => {
      const service = new CloudinaryService();
      vi.spyOn(cloudinary, 'config').mockReturnValue({} as any);
      const destroySpy = vi
        .spyOn(cloudinary.uploader, 'destroy')
        .mockResolvedValue({ result: 'ok' } as any);

      const pdfResult = await service.deleteByUrl(
        'https://res.cloudinary.com/autonomous-cloud/raw/upload/v1740000000/autonomous/documents/bi-123.pdf',
      );

      expect(destroySpy).toHaveBeenCalledWith('autonomous/documents/bi-123.pdf', {
        resource_type: 'raw',
        invalidate: true,
      });
      expect(pdfResult.deleted).toBe(true);
      expect(pdfResult.resourceType).toBe('raw');
    });

    it('deve alterar (substituir) ficheiro no Cloudinary: envia o novo e apaga o antigo', async () => {
      const service = new CloudinaryService();
      const uploadSpy = vi.spyOn(service, 'uploadBuffer').mockResolvedValue({
        url: 'https://res.cloudinary.com/autonomous-cloud/image/upload/v1740000002/autonomous/avatars/new-id.png',
        publicId: 'autonomous/avatars/new-id',
        resourceType: 'image',
        format: 'png',
        bytes: 999,
        folder: 'autonomous/avatars',
      });
      const deleteSpy = vi.spyOn(service, 'deleteByUrl').mockResolvedValue({
        deleted: true,
        result: 'ok',
        publicId: 'autonomous/avatars/old-id',
        resourceType: 'image',
      });

      const oldUrl =
        'https://res.cloudinary.com/autonomous-cloud/image/upload/v1740000001/autonomous/avatars/old-id.png';
      const replaced = await service.replaceByUrl(Buffer.from('new-img'), oldUrl, {
        folder: 'avatars',
        resourceType: 'image',
        extension: 'png',
      });

      expect(uploadSpy).toHaveBeenCalledTimes(1);
      expect(deleteSpy).toHaveBeenCalledWith(oldUrl);
      expect(replaced.previousDeleted).toBe(true);
      expect(replaced.replacedUrl).toBe(oldUrl);
      expect(replaced.url).toContain('new-id.png');
    });
  });

  describe('ImageUploadService + DocumentUploadService com Cloudinary', () => {
    it('deve validar MIME e tamanho máximo de imagem e enviar via Cloudinary quando configurado', async () => {
      const cloudinaryService = new CloudinaryService();
      vi.spyOn(cloudinaryService, 'isConfigured').mockReturnValue(true);
      vi.spyOn(cloudinaryService, 'uploadBuffer').mockResolvedValue({
        url: 'https://res.cloudinary.com/autonomous-cloud/image/upload/v1/autonomous/avatars/u1.webp',
        publicId: 'autonomous/avatars/u1',
        resourceType: 'image',
        format: 'webp',
        bytes: 2048,
        width: 400,
        height: 400,
        folder: 'autonomous/avatars',
      });
      const deleteSpy = vi.spyOn(cloudinaryService, 'deleteByUrl').mockResolvedValue({
        deleted: true,
        result: 'ok',
        publicId: 'autonomous/avatars/old',
        resourceType: 'image',
      });

      const imageService = new ImageUploadService(cloudinaryService);

      // Rejeita formato inválido
      await expect(
        imageService.saveImage(createMockMulterFile({ mimetype: 'application/zip' }), 'avatars'),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Rejeita tamanho > 5MB
      await expect(
        imageService.saveImage(createMockMulterFile({ size: 6 * 1024 * 1024 }), 'avatars'),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Substitui imagem existente no Cloudinary
      const oldUrl =
        'https://res.cloudinary.com/autonomous-cloud/image/upload/v1/autonomous/avatars/old.png';
      const replaced = await imageService.replaceImage(
        createMockMulterFile({ mimetype: 'image/webp' }),
        'avatars',
        oldUrl,
      );

      expect(replaced.provider).toBe('cloudinary');
      expect(replaced.url).toContain('res.cloudinary.com');
      expect(replaced.publicId).toBe('autonomous/avatars/u1');
      expect(deleteSpy).toHaveBeenCalledWith(oldUrl);
    });

    it('deve enviar PDF/DOCX como resourceType=raw e foto de documento como resourceType=image no Cloudinary', async () => {
      const cloudinaryService = new CloudinaryService();
      vi.spyOn(cloudinaryService, 'isConfigured').mockReturnValue(true);
      const uploadSpy = vi
        .spyOn(cloudinaryService, 'uploadBuffer')
        .mockResolvedValueOnce({
          url: 'https://res.cloudinary.com/autonomous-cloud/raw/upload/v1/autonomous/certificates/doc1.pdf',
          publicId: 'autonomous/certificates/doc1.pdf',
          resourceType: 'raw',
          format: 'pdf',
          bytes: 5120,
          folder: 'autonomous/certificates',
        })
        .mockResolvedValueOnce({
          url: 'https://res.cloudinary.com/autonomous-cloud/image/upload/v1/autonomous/verifications/bi.jpg',
          publicId: 'autonomous/verifications/bi',
          resourceType: 'image',
          format: 'jpg',
          bytes: 3000,
          folder: 'autonomous/verifications',
        });

      const docService = new DocumentUploadService(cloudinaryService);

      const pdfRes = await docService.saveDocument(
        createMockMulterFile({
          originalname: 'certificado.pdf',
          mimetype: 'application/pdf',
        }),
        'certificates',
      );
      expect(pdfRes.provider).toBe('cloudinary');
      expect(pdfRes.url).toContain('/raw/upload/');
      expect(uploadSpy).toHaveBeenNthCalledWith(
        1,
        expect.any(Buffer),
        expect.objectContaining({ resourceType: 'raw', extension: 'pdf', folder: 'certificates' }),
      );

      const imgDocRes = await docService.saveDocument(
        createMockMulterFile({
          originalname: 'bi-frente.jpg',
          mimetype: 'image/jpeg',
        }),
        'verifications',
      );
      expect(imgDocRes.provider).toBe('cloudinary');
      expect(imgDocRes.url).toContain('/image/upload/');
      expect(uploadSpy).toHaveBeenNthCalledWith(
        2,
        expect.any(Buffer),
        expect.objectContaining({
          resourceType: 'image',
          extension: 'jpg',
          folder: 'verifications',
        }),
      );

      // Rejeita MIME não suportado
      await expect(
        docService.saveDocument(
          createMockMulterFile({ mimetype: 'application/x-msdownload' }),
          'documents',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
