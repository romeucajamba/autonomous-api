import { Global, Module } from '@nestjs/common';
import { CloudinaryService } from './cloudinary.service.js';
import { ImageUploadService } from './image/image-upload.service.js';
import { DocumentUploadService } from './doc/document-upload.service.js';
import { FilesController } from './files.controller.js';

@Global()
@Module({
  controllers: [FilesController],
  providers: [CloudinaryService, ImageUploadService, DocumentUploadService],
  exports: [CloudinaryService, ImageUploadService, DocumentUploadService],
})
export class UploadModule {}
