import { Global, Module } from '@nestjs/common';
import { ImageUploadService } from './image/image-upload.service.js';
import { DocumentUploadService } from './doc/document-upload.service.js';

@Global()
@Module({
  providers: [ImageUploadService, DocumentUploadService],
  exports: [ImageUploadService, DocumentUploadService],
})
export class UploadModule {}
