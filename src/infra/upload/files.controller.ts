import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { HeavyOperation } from '../../common/decorators/heavy-operation.decorator.js';
import {
  CloudinaryService,
  type CloudinaryResourceType,
} from './cloudinary.service.js';
import {
  ImageUploadService,
  type ImageUploadFolder,
} from './image/image-upload.service.js';
import {
  DocumentUploadService,
  type DocumentUploadFolder,
} from './doc/document-upload.service.js';
import {
  ReplaceFileDto,
  UploadDocumentMetaDto,
  UploadImageMetaDto,
} from './dto/files.dto.js';

const VALID_IMAGE_FOLDERS = new Set<ImageUploadFolder>([
  'avatars',
  'portfolio',
  'catalog',
  'requests',
  'chat',
  'disputes',
  'general',
]);

const VALID_DOCUMENT_FOLDERS = new Set<DocumentUploadFolder>([
  'documents',
  'certificates',
  'verifications',
  'disputes',
  'invoices',
]);

@ApiTags('Ficheiros & Media (Cloudinary)')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('files')
export class FilesController {
  constructor(
    private readonly cloudinaryService: CloudinaryService,
    private readonly imageUploadService: ImageUploadService,
    private readonly documentUploadService: DocumentUploadService,
  ) {}

  @Post('image')
  @HeavyOperation({ key: 'file-upload', maxConcurrent: 8, maxPerActor: 2, timeoutMs: 30_000 })
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Ficheiro de imagem (JPEG, PNG, WEBP ou GIF até 5 MB)',
        },
        folder: {
          type: 'string',
          enum: ['avatars', 'portfolio', 'catalog', 'requests', 'chat', 'disputes', 'general'],
          example: 'general',
          description: 'Pasta lógica no Cloudinary (opcional, padrão: general)',
        },
      },
    },
  })
  @ApiOperation({
    summary: 'Guardar (upload) imagem no Cloudinary',
    description:
      'Recebe uma imagem via Multer (multipart/form-data), guarda no Cloudinary e devolve a URL pública segura para armazenamento na base de dados.',
  })
  @ApiResponse({ status: 201, description: 'Imagem guardada com sucesso no Cloudinary.' })
  @ApiResponse({ status: 400, description: 'Ficheiro ausente, formato inválido ou acima de 5 MB.' })
  async uploadImage(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadImageMetaDto,
  ) {
    const folder = dto?.folder;
    const safeFolder: ImageUploadFolder =
      folder && VALID_IMAGE_FOLDERS.has(folder) ? folder : 'general';

    const uploaded = await this.imageUploadService.saveImage(file, safeFolder);
    return {
      message: 'Imagem guardada com sucesso.',
      file: uploaded,
    };
  }

  @Post('document')
  @HeavyOperation({ key: 'file-upload', maxConcurrent: 8, maxPerActor: 2, timeoutMs: 30_000 })
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Documento (PDF, DOC, DOCX, JPEG, PNG ou WEBP até 10 MB)',
        },
        folder: {
          type: 'string',
          enum: ['documents', 'certificates', 'verifications', 'disputes', 'invoices'],
          example: 'documents',
          description: 'Pasta lógica no Cloudinary (opcional, padrão: documents)',
        },
      },
    },
  })
  @ApiOperation({
    summary: 'Guardar (upload) documento no Cloudinary',
    description:
      'Recebe um documento (PDF, DOC, DOCX ou imagem) via Multer, guarda no Cloudinary e devolve a URL pública segura para persistência na base de dados.',
  })
  @ApiResponse({ status: 201, description: 'Documento guardado com sucesso no Cloudinary.' })
  @ApiResponse({ status: 400, description: 'Ficheiro ausente, formato inválido ou acima de 10 MB.' })
  async uploadDocument(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadDocumentMetaDto,
  ) {
    const folder = dto?.folder;
    const safeFolder: DocumentUploadFolder =
      folder && VALID_DOCUMENT_FOLDERS.has(folder) ? folder : 'documents';

    const uploaded = await this.documentUploadService.saveDocument(file, safeFolder);
    return {
      message: 'Documento guardado com sucesso.',
      file: uploaded,
    };
  }

  @Get('info')
  @ApiOperation({
    summary: 'Ler metadados e URL de ficheiro no Cloudinary',
    description:
      'Consulta metadados (formato, tamanho, dimensões, URL segura e URL otimizada) de uma imagem ou documento guardado no Cloudinary através da sua URL ou publicId.',
  })
  @ApiQuery({
    name: 'url',
    required: false,
    description: 'URL do ficheiro no Cloudinary guardada na base de dados',
  })
  @ApiQuery({
    name: 'publicId',
    required: false,
    description: 'Identificador público (public_id) no Cloudinary (alternativo à url)',
  })
  @ApiQuery({
    name: 'resourceType',
    required: false,
    enum: ['image', 'raw', 'video'],
    description: 'Tipo de recurso no Cloudinary (opcional)',
  })
  @ApiResponse({ status: 200, description: 'Metadados do ficheiro devolvidos com sucesso.' })
  @ApiResponse({ status: 404, description: 'Ficheiro não encontrado no Cloudinary.' })
  async getFileInfo(
    @Query('url') url?: string,
    @Query('publicId') publicId?: string,
    @Query('resourceType') resourceType?: CloudinaryResourceType,
  ) {
    const target = url?.trim() || publicId?.trim();
    if (!target) {
      throw new BadRequestException(
        'Informe o parâmetro de consulta "url" ou "publicId".',
      );
    }

    const file = await this.cloudinaryService.getResourceInfo(target, resourceType);
    return {
      message: 'Informações do ficheiro obtidas com sucesso.',
      file,
    };
  }

  @Put('replace')
  @HeavyOperation({ key: 'file-upload', maxConcurrent: 8, maxPerActor: 2, timeoutMs: 30_000 })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'oldUrl'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Novo ficheiro (imagem até 5 MB ou documento até 10 MB)',
        },
        oldUrl: {
          type: 'string',
          example: 'https://res.cloudinary.com/demo/image/upload/v1700000000/autonomous/avatars/old.jpg',
          description: 'URL antiga do ficheiro a ser substituído e apagado no Cloudinary',
        },
        type: {
          type: 'string',
          enum: ['image', 'document'],
          example: 'image',
          description: 'Tipo do ficheiro: image (padrão) ou document',
        },
        folder: {
          type: 'string',
          example: 'avatars',
          description: 'Pasta lógica de destino no Cloudinary',
        },
      },
    },
  })
  @ApiOperation({
    summary: 'Alterar (substituir) imagem ou documento no Cloudinary',
    description:
      'Envia o novo ficheiro via Multer para o Cloudinary, apaga o ficheiro anterior indicado em oldUrl e devolve a nova URL para atualizar na base de dados.',
  })
  @ApiResponse({ status: 200, description: 'Ficheiro alterado/substituído com sucesso.' })
  @ApiResponse({ status: 400, description: 'Ficheiro inválido ou parâmetros em falta.' })
  async replaceFile(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: ReplaceFileDto,
  ) {
    const { oldUrl, type, folder } = dto || {};
    if (!oldUrl || !oldUrl.trim()) {
      throw new BadRequestException(
        'Informe o campo "oldUrl" com a URL do ficheiro anterior a substituir.',
      );
    }

    if (type === 'document') {
      const safeFolder: DocumentUploadFolder =
        folder && VALID_DOCUMENT_FOLDERS.has(folder as DocumentUploadFolder)
          ? (folder as DocumentUploadFolder)
          : 'documents';
      const replaced = await this.documentUploadService.replaceDocument(
        file,
        safeFolder,
        oldUrl.trim(),
      );
      return {
        message: 'Documento alterado com sucesso.',
        file: replaced,
      };
    }

    const safeFolder: ImageUploadFolder =
      folder && VALID_IMAGE_FOLDERS.has(folder as ImageUploadFolder)
        ? (folder as ImageUploadFolder)
        : 'general';
    const replaced = await this.imageUploadService.replaceImage(
      file,
      safeFolder,
      oldUrl.trim(),
    );
    return {
      message: 'Imagem alterada com sucesso.',
      file: replaced,
    };
  }

  @Delete()
  @ApiOperation({
    summary: 'Apagar ficheiro (imagem ou documento) no Cloudinary',
    description:
      'Remove permanentemente um ficheiro no Cloudinary (ou ficheiro local legado) informando a sua URL guardada na base de dados ou o seu publicId.',
  })
  @ApiQuery({
    name: 'url',
    required: false,
    description: 'URL completa do ficheiro a apagar',
  })
  @ApiQuery({
    name: 'publicId',
    required: false,
    description: 'public_id do ficheiro no Cloudinary (alternativo à url)',
  })
  @ApiQuery({
    name: 'resourceType',
    required: false,
    enum: ['image', 'raw', 'video'],
    description: 'Tipo de recurso no Cloudinary (obrigatório apenas se usar publicId de documento raw)',
  })
  @ApiResponse({ status: 200, description: 'Operação de remoção executada.' })
  @ApiResponse({ status: 400, description: 'Nem url nem publicId foram fornecidos.' })
  async deleteFile(
    @Query('url') url?: string,
    @Query('publicId') publicId?: string,
    @Query('resourceType') resourceType?: CloudinaryResourceType,
  ) {
    if (!url?.trim() && !publicId?.trim()) {
      throw new BadRequestException(
        'Informe o parâmetro de consulta "url" ou "publicId" para apagar o ficheiro.',
      );
    }

    if (publicId?.trim() && !url?.trim()) {
      const result = await this.cloudinaryService.deleteByPublicId(
        publicId.trim(),
        resourceType || 'image',
      );
      return {
        message: result.deleted
          ? 'Ficheiro removido do Cloudinary com sucesso.'
          : 'Ficheiro não encontrado ou já removido.',
        ...result,
      };
    }

    const targetUrl = url!.trim();
    const isCloudinary = Boolean(this.cloudinaryService.extractAssetFromUrl(targetUrl));
    if (isCloudinary) {
      const result = await this.cloudinaryService.deleteByUrl(targetUrl);
      return {
        message: result.deleted
          ? 'Ficheiro removido do Cloudinary com sucesso.'
          : 'Ficheiro não encontrado ou já removido.',
        ...result,
      };
    }

    const localResult = await this.imageUploadService.deleteImageByUrl(targetUrl);
    return {
      message: localResult.deleted
        ? 'Ficheiro local removido com sucesso.'
        : 'Ficheiro não encontrado ou já removido.',
      deleted: localResult.deleted,
      result: localResult.deleted ? 'ok' : 'not_found',
      publicId: null,
      resourceType: null,
    };
  }
}
