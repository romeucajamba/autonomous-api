import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  Ip,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { AdminProvidersService } from './admin-providers.service.js';
import { ReviewProviderApprovalDto } from './dto/review-provider-approval.dto.js';
import { ReviewVerificationDto } from './dto/review-verification.dto.js';
import { AdminQueryProvidersDto } from './dto/admin-query-providers.dto.js';
import { AdminQueryAuditLogsDto } from './dto/admin-query-audit-logs.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { RequirePermission } from '../../common/decorators/require-permission.decorator.js';
import { Permission } from '../../common/types/permission.enum.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Administração - Prestadores & Painel')
@ApiBearerAuth('JWT-auth')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.SUPPORT, Role.FINANCIAL)
export class AdminProvidersController {
  constructor(private readonly adminProvidersService: AdminProvidersService) {}

  @Get('providers')
  @ApiOperation({
    summary: 'Listar prestadores para aprovação / revisão administrativa',
    description:
      'Permite filtrar prestadores por approvalStatus (pending, approved, rejected). Padrão: pending.',
  })
  async listProvidersForReview(@Query() query: AdminQueryProvidersDto) {
    return this.adminProvidersService.listProvidersForReview(query);
  }

  @Get('providers/verifications')
  @ApiOperation({
    summary: 'Listar verificações documentais e de antecedentes dos prestadores',
  })
  async listVerifications(
    @Query('status') status?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.adminProvidersService.listVerifications({ status, page, limit });
  }

  @Post('providers/verifications/:id/review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Aprovar ou rejeitar verificação documental/antecedentes (atualiza badges automaticamente)',
  })
  @ApiParam({ name: 'id', description: 'UUID da verificação documental' })
  async reviewVerification(
    @Param('id') id: string,
    @Body() dto: ReviewVerificationDto,
    @CurrentUser() admin: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.adminProvidersService.reviewVerification(
      id,
      dto.status,
      dto.note,
      admin,
      ip,
    );
  }

  @Post('providers/:id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Aprovar prestador de serviços (torna-o visível na descoberta e auto-matching)',
  })
  @ApiParam({ name: 'id', description: 'UUID do perfil do prestador ou do utilizador' })
  async approveProvider(
    @Param('id') id: string,
    @Body() dto: ReviewProviderApprovalDto,
    @CurrentUser() admin: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.adminProvidersService.approveProvider(id, dto.note, admin, ip);
  }

  @Post('providers/:id/reject')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.ADMIN, Role.SUPPORT)
  @RequirePermission(Permission.MANAGE_PROVIDERS)
  @ApiOperation({
    summary: 'Rejeitar candidatura de prestador de serviços',
  })
  @ApiParam({ name: 'id', description: 'UUID do perfil do prestador ou do utilizador' })
  async rejectProvider(
    @Param('id') id: string,
    @Body() dto: ReviewProviderApprovalDto,
    @CurrentUser() admin: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.adminProvidersService.rejectProvider(id, dto.note, admin, ip);
  }

  @Post('providers/:id/suspend')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.ADMIN, Role.SUPPORT)
  @RequirePermission(Permission.MANAGE_PROVIDERS)
  @ApiOperation({
    summary: 'Suspender prestador de serviços (bloqueia acesso e disponibilidade)',
  })
  @ApiParam({ name: 'id', description: 'UUID do perfil do prestador ou do utilizador' })
  async suspendProvider(
    @Param('id') id: string,
    @Body() dto: ReviewProviderApprovalDto,
    @CurrentUser() admin: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.adminProvidersService.suspendProvider(id, dto.note, admin, ip);
  }

  @Get('dashboard/overview')
  @RequirePermission(Permission.VIEW_AUDIT_LOGS)
  @ApiOperation({
    summary: 'Visão geral executiva da plataforma (KPIs e alertas)',
  })
  async getPlatformOverview() {
    return this.adminProvidersService.getPlatformOverview();
  }

  @Get('audit-logs')
  @ApiOperation({
    summary: 'Consultar histórico de auditoria (Audit Logs) da plataforma',
  })
  async listAuditLogs(@Query() query: AdminQueryAuditLogsDto) {
    return this.adminProvidersService.listAuditLogs(query);
  }
}
