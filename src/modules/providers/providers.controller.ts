import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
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
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiConsumes,
} from '@nestjs/swagger';
import { ProvidersService } from './providers.service.js';
import { QueryProvidersDto } from './dto/query-providers.dto.js';
import { ProviderOnboardingDto } from './dto/provider-onboarding.dto.js';
import { UpdateProviderProfileDto } from './dto/update-provider-profile.dto.js';
import { UpdateProviderCategoriesDto } from './dto/update-provider-categories.dto.js';
import { UpdateServiceAreaDto } from './dto/update-service-area.dto.js';
import { UpdateAvailabilityDto } from './dto/update-availability.dto.js';
import { BlockCalendarSlotDto } from './dto/block-calendar-slot.dto.js';
import { SubmitVerificationDto } from './dto/submit-verification.dto.js';
import { CreateProviderPostDto } from './dto/create-provider-post.dto.js';
import { CreateProviderCertificateDto } from './dto/create-provider-certificate.dto.js';
import {
  UploadCertificateMetaDto,
  UploadPortfolioMetaDto,
} from './dto/upload-media.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Prestadores & Descoberta')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('providers')
export class ProvidersController {
  constructor(private readonly providersService: ProvidersService) {}

  @Get()
  @ApiOperation({
    summary: 'Descoberta de prestadores de serviços profissionais',
    description:
      'Explora profissionais ativos e aprovados com filtros por área de atuação, categoria, província, município, badge (selo), disponibilidade imediata e pesquisa textual.',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de prestadores de serviços retornada com sucesso.',
  })
  async listProviders(@Query() query: QueryProvidersDto) {
    return this.providersService.listProviders(query);
  }

  @Patch('onboarding')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Concluir onboarding e submeter perfil de prestador para aprovação',
  })
  async completeOnboarding(
    @Body() dto: ProviderOnboardingDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.completeOnboarding(dto, user, ip);
  }

  @Patch('me/profile')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Atualizar dados profissionais (especialidades, descrição, zona de atendimento)',
  })
  async updateMyProviderProfile(
    @Body() dto: UpdateProviderProfileDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.updateProviderProfile(dto, user, ip);
  }

  // --- Categorias Múltiplas (N:N) ---

  @Get('me/categories')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({ summary: 'Listar categorias de serviço associadas ao prestador' })
  async getMyCategories(@CurrentUser() user: JwtPayload) {
    return this.providersService.getMyCategories(user);
  }

  @Put('me/categories')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Definir múltiplas categorias de serviço prestadas (substitui lista atual)',
  })
  async setMyCategories(
    @Body() dto: UpdateProviderCategoriesDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.setMyCategories(dto, user, ip);
  }

  // --- Área Geográfica de Atuação ---

  @Patch('me/service-area')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Definir área geográfica de atuação (província, municípios, raio km e coordenadas)',
  })
  async updateServiceArea(
    @Body() dto: UpdateServiceAreaDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.updateServiceArea(dto, user, ip);
  }

  // --- Disponibilidade / Horário de Trabalho ---

  @Patch('me/availability')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Definir disponibilidade e horário semanal de trabalho do prestador',
  })
  async updateAvailability(
    @Body() dto: UpdateAvailabilityDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.updateAvailability(dto, user, ip);
  }

  @Get('me/agenda')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Consultar agenda sincronizada do prestador (múltiplos pedidos simultâneos e bloqueios)',
  })
  async getMyAgenda(
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.providersService.getMyAgenda(user, from, to);
  }

  @Post('me/calendar/block')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({ summary: 'Bloquear manualmente um intervalo de horário na agenda' })
  async blockCalendarSlot(
    @Body() dto: BlockCalendarSlotDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.blockCalendarSlot(dto, user, ip);
  }

  @Delete('me/calendar/block/:slotId')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER, Role.ADMIN)
  @ApiOperation({ summary: 'Remover bloqueio manual de horário da agenda' })
  async unblockCalendarSlot(
    @Param('slotId') slotId: string,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.unblockCalendarSlot(slotId, user, ip);
  }

  // --- Estatísticas & Badges (Próprio Prestador) ---

  @Get('me/stats')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Consultar estatísticas do próprio prestador (serviços concluídos, taxa de aceitação, tempo médio de resposta)',
  })
  async getMyStats(@CurrentUser() user: JwtPayload) {
    return this.providersService.getMyStats(user);
  }

  @Post('me/badges/recalculate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Recalcular e sincronizar badges/selos do prestador autenticado',
  })
  async recalculateMyBadges(@CurrentUser() user: JwtPayload) {
    return this.providersService.recalculateMyBadges(user);
  }

  // --- Portfólio (URL ou Upload Direto) ---

  @Get('me/posts')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({ summary: 'Listar publicações do portfólio do prestador autenticado' })
  async listMyPosts(@CurrentUser() user: JwtPayload) {
    return this.providersService.listMyPosts(user);
  }

  @Post('me/posts')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({ summary: 'Adicionar trabalho/foto ao portfólio via URL' })
  async addPost(
    @Body() dto: CreateProviderPostDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.addPost(dto, user, ip);
  }

  @Post('me/posts/upload')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload direto de foto para o portfólio (JPEG, PNG ou WEBP até 5 MB)',
  })
  async uploadPortfolioImage(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadPortfolioMetaDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.uploadPortfolioImage(
      file,
      {
        caption: dto?.caption,
        highlightTitle: dto?.highlightTitle,
        postType: dto?.postType,
      },
      user,
      ip,
    );
  }

  @Delete('me/posts/:postId')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER, Role.ADMIN)
  @ApiOperation({ summary: 'Remover publicação do portfólio' })
  async deletePost(
    @Param('postId') postId: string,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.deletePost(postId, user, ip);
  }

  // --- Documentos & Certificações (URL ou Upload Direto) ---

  @Get('me/certificates')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({ summary: 'Listar documentos e certificações do prestador autenticado' })
  async listMyCertificates(@CurrentUser() user: JwtPayload) {
    return this.providersService.listMyCertificates(user);
  }

  @Post('me/certificates')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({ summary: 'Adicionar certificado/documento ao perfil via URL' })
  async addCertificate(
    @Body() dto: CreateProviderCertificateDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.addCertificate(dto, user, ip);
  }

  @Post('me/certificates/upload')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload direto de documento de identificação ou certificação (PDF/JPEG/PNG/WEBP até 10 MB)',
  })
  async uploadCertificateDocument(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadCertificateMetaDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.uploadCertificateDocument(
      file,
      { name: dto?.name, documentType: dto?.documentType },
      user,
      ip,
    );
  }

  @Delete('me/certificates/:certId')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER, Role.ADMIN)
  @ApiOperation({ summary: 'Remover certificado/documento do perfil' })
  async deleteCertificate(
    @Param('certId') certId: string,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.deleteCertificate(certId, user, ip);
  }

  // --- Verificação Documental & Antecedentes ---

  @Get('me/verifications')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Listar estado das verificações documentais e de antecedentes do prestador',
  })
  async listMyVerifications(@CurrentUser() user: JwtPayload) {
    return this.providersService.listMyVerifications(user);
  }

  @Post('me/verifications')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary: 'Submeter documento de identificação ou registo criminal para verificação',
    description:
      'Envia o documento para a entidade externa de verificação (se configurada) ou para a fila de revisão administrativa.',
  })
  async submitVerification(
    @Body() dto: SubmitVerificationDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.providersService.submitVerification(dto, file, user, ip);
  }

  // --- Rotas Públicas/Autenticadas por ID de Prestador ---

  @Get(':id/availability')
  @ApiOperation({ summary: 'Consultar disponibilidade e horário de trabalho de um prestador' })
  @ApiParam({ name: 'id', description: 'UUID do perfil do prestador ou ID do utilizador' })
  async getProviderAvailability(@Param('id') id: string) {
    return this.providersService.getProviderAvailability(id);
  }

  @Get(':id/calendar')
  @ApiOperation({
    summary: 'Consultar calendário de disponibilidade dia-a-dia de um prestador (horários livres e reservados)',
  })
  @ApiParam({ name: 'id', description: 'UUID do perfil do prestador ou ID do utilizador' })
  async getProviderCalendar(
    @Param('id') id: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.providersService.getProviderCalendar(id, from, to);
  }

  @Get(':id/stats')
  @ApiOperation({
    summary: 'Consultar estatísticas públicas de desempenho de um prestador',
  })
  @ApiParam({ name: 'id', description: 'UUID do perfil do prestador ou ID do utilizador' })
  async getProviderStats(@Param('id') id: string) {
    return this.providersService.getProviderStats(id);
  }

  @Get(':id/badges')
  @ApiOperation({
    summary: 'Consultar badges/selos conquistados por um prestador (ex.: Verificado, Top Prestador)',
  })
  @ApiParam({ name: 'id', description: 'UUID do perfil do prestador ou ID do utilizador' })
  async getProviderBadges(@Param('id') id: string) {
    return this.providersService.getProviderBadges(id);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Consultar perfil público detalhado de um prestador de serviços',
    description:
      'Retorna perfil aprovado, categorias, área geográfica, disponibilidade, badges/selos, portfólio, certificados e catálogo de serviços.',
  })
  @ApiParam({
    name: 'id',
    description: 'UUID do perfil do prestador ou ID do utilizador',
  })
  async getProviderById(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.providersService.getProviderById(id, user);
  }
}
