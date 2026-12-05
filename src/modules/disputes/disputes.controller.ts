import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Ip,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
  ApiConsumes,
} from '@nestjs/swagger';
import { DisputesService } from './disputes.service.js';
import {
  CreateDisputeDto,
  AddDisputeEvidenceDto,
  UpdateDisputeStatusDto,
  ResolveDisputeDto,
  QueryDisputesDto,
} from './dto/dispute.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { RequirePermission } from '../../common/decorators/require-permission.decorator.js';
import { Permission } from '../../common/types/permission.enum.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Disputas & Resolução de Conflitos')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('disputes')
export class DisputesController {
  constructor(private readonly disputesService: DisputesService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.CLIENT, Role.PROVIDER)
  @ApiOperation({
    summary: 'Abrir disputa sobre um serviço (Cliente ou Prestador)',
  })
  async openDispute(
    @Body() dto: CreateDisputeDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.disputesService.openDispute(dto, user, ip);
  }

  @Get()
  @ApiOperation({
    summary: 'Histórico de disputas (próprias para cliente/prestador; todas para Admin/Suporte)',
  })
  async listDisputes(
    @Query() query: QueryDisputesDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.disputesService.listDisputes(query, user);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Consultar detalhes completos e evidências de uma disputa' })
  @ApiParam({ name: 'id', description: 'UUID da disputa' })
  async getDisputeById(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.disputesService.getDisputeById(id, user);
  }

  @Post(':id/evidence')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary: 'Anexar evidência à disputa (upload de foto/documento, mensagem de chat ou nota)',
  })
  @ApiParam({ name: 'id', description: 'UUID da disputa' })
  async addEvidence(
    @Param('id') id: string,
    @Body() dto: AddDisputeEvidenceDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.disputesService.addEvidence(id, dto, file, user, ip);
  }

  @Patch(':id/status')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.SUPPORT)
  @RequirePermission(Permission.MANAGE_DISPUTES)
  @ApiOperation({
    summary: 'Atualizar estado da disputa (open, in_review, escalated) — Admin / Suporte',
  })
  @ApiParam({ name: 'id', description: 'UUID da disputa' })
  async updateDisputeStatus(
    @Param('id') id: string,
    @Body() dto: UpdateDisputeStatusDto,
    @CurrentUser() staff: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.disputesService.updateDisputeStatus(id, dto, staff, ip);
  }

  @Post(':id/resolve')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.SUPPORT, Role.FINANCIAL)
  @RequirePermission(Permission.MANAGE_DISPUTES)
  @ApiOperation({
    summary: 'Mediar e resolver disputa (reembolso total/parcial, libertação ao prestador ou arquivamento)',
  })
  @ApiParam({ name: 'id', description: 'UUID da disputa' })
  async resolveDispute(
    @Param('id') id: string,
    @Body() dto: ResolveDisputeDto,
    @CurrentUser() admin: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.disputesService.resolveDispute(id, dto, admin, ip);
  }
}
