import {
  Injectable,
  Optional,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { DisputesRepository } from './disputes.repository.js';
import { AuditService } from '../audit/audit.service.js';
import { RefundsService } from '../refunds/refunds.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ImageUploadService } from '../../infra/upload/image/image-upload.service.js';
import { DocumentUploadService } from '../../infra/upload/doc/document-upload.service.js';
import {
  CreateDisputeDto,
  AddDisputeEvidenceDto,
  UpdateDisputeStatusDto,
  ResolveDisputeDto,
  QueryDisputesDto,
} from './dto/dispute.dto.js';
import { Role } from '../../generated/prisma/client.js';
import { isAdminStaffRole } from '../../common/types/permission.enum.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@Injectable()
export class DisputesService {
  private readonly logger = new Logger(DisputesService.name);

  constructor(
    private readonly repository: DisputesRepository,
    private readonly auditService: AuditService,
    @Optional() private readonly refundsService?: RefundsService,
    @Optional() private readonly paymentsService?: PaymentsService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly imageUploadService?: ImageUploadService,
    @Optional() private readonly documentUploadService?: DocumentUploadService,
  ) {}

  /**
   * Abrir disputa sobre um serviço (Cliente ou Prestador)
   */
  async openDispute(
    dto: CreateDisputeDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const request = await this.repository.findRequestForDispute(dto.requestId);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    const isClient =
      request.client.userId === currentUser.sub ||
      request.clientId === currentUser.profileId;
    const isProvider =
      request.provider.userId === currentUser.sub ||
      request.providerId === currentUser.profileId;

    if (!isClient && !isProvider) {
      throw new ForbiddenException(
        'Apenas o cliente ou o prestador participantes do serviço podem abrir uma disputa.',
      );
    }

    if (request.disputes && request.disputes.length > 0) {
      throw new ConflictException(
        `Já existe uma disputa ativa (${request.disputes[0].id}) aberta para esta solicitação.`,
      );
    }

    const openedByRole: 'client' | 'provider' = isClient ? 'client' : 'provider';
    const payment = request.payments?.[0] || null;

    const initialEvidences: Array<{
      submittedByUserId: string;
      submittedByRole: string;
      evidenceType: string;
      fileUrl?: string;
      chatMessageId?: string;
      description?: string;
    }> = [];

    if (dto.evidenceUrls?.length) {
      for (const url of dto.evidenceUrls) {
        initialEvidences.push({
          submittedByUserId: currentUser.sub,
          submittedByRole: openedByRole,
          evidenceType: 'photo',
          fileUrl: url.trim(),
          description: 'Evidência inicial anexada na abertura da disputa',
        });
      }
    }

    if (dto.chatMessageIds?.length && this.repository.findChatMessageForRequest) {
      for (const msgId of dto.chatMessageIds) {
        const msg = await this.repository.findChatMessageForRequest(msgId, request.id);
        if (msg) {
          initialEvidences.push({
            submittedByUserId: currentUser.sub,
            submittedByRole: openedByRole,
            evidenceType: 'chat_message',
            chatMessageId: msg.id,
            description: `Mensagem do chat (${msg.senderRole}): "${msg.content.slice(0, 200)}"`,
          });
        }
      }
    }

    const dispute = await this.repository.createDispute({
      requestId: request.id,
      paymentId: payment?.id || null,
      openedByUserId: currentUser.sub,
      openedByRole,
      clientId: request.clientId,
      providerId: request.providerId,
      category: dto.category,
      subject: dto.subject.trim(),
      description: dto.description.trim(),
      priority: dto.priority || 'normal',
      initialEvidences,
    });

    // Notificar contraparte (in-app + email + SMS crítico)
    if (this.notificationsService) {
      const counterparty = isClient ? request.provider : request.client;
      if (counterparty.userId) {
        await this.notificationsService.notifyUser({
          userId: counterparty.userId,
          type: 'dispute_opened',
          title: `Disputa aberta sobre "${request.serviceName}"`,
          body: `Foi aberta uma disputa ("${dispute.subject}"). Pode anexar evidências e acompanhar a mediação.`,
          email: counterparty.user?.email,
          phone: counterparty.user?.phone || counterparty.phone || undefined,
          critical: true,
          data: { disputeId: dispute.id, requestId: request.id },
        });
      }
    }

    this.logger.warn(
      `[DISPUTE_OPENED] Disputa ${dispute.id} aberta por ${openedByRole} (${currentUser.sub}) no Request ${request.id} | Categoria: ${dto.category} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'DISPUTE_OPENED',
      entity: 'Dispute',
      entityId: dispute.id,
      details: {
        requestId: request.id,
        paymentId: payment?.id || null,
        category: dto.category,
        priority: dispute.priority,
        openedByRole,
      },
      ipAddress,
    });

    return {
      message: 'Disputa aberta com sucesso e encaminhada para análise/mediação.',
      dispute,
    };
  }

  /**
   * Anexar evidências à disputa (upload de foto/documento, referência de mensagem de chat ou nota)
   */
  async addEvidence(
    disputeId: string,
    dto: AddDisputeEvidenceDto,
    file: Express.Multer.File | undefined,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const dispute = await this.repository.findById(disputeId);
    if (!dispute) {
      throw new NotFoundException('Disputa não encontrada.');
    }

    if (dispute.status === 'resolved') {
      throw new BadRequestException(
        'Não é possível anexar novas evidências a uma disputa já resolvida.',
      );
    }

    const isStaff = isAdminStaffRole(currentUser.role);
    const isClient =
      dispute.client.userId === currentUser.sub ||
      dispute.clientId === currentUser.profileId;
    const isProvider =
      dispute.provider.userId === currentUser.sub ||
      dispute.providerId === currentUser.profileId;

    if (!isStaff && !isClient && !isProvider) {
      throw new ForbiddenException(
        'Apenas os participantes da disputa ou administradores podem anexar evidências.',
      );
    }

    let fileUrl = dto.fileUrl?.trim();
    let description = dto.description?.trim();
    const submittedByRole = isStaff ? 'admin' : isClient ? 'client' : 'provider';

    if (file) {
      if (dto.evidenceType === 'document' && this.documentUploadService) {
        const uploaded = await this.documentUploadService.saveDocument(file, 'disputes');
        fileUrl = uploaded.url;
      } else if (this.imageUploadService) {
        const uploaded = await this.imageUploadService.saveImage(file, 'disputes');
        fileUrl = uploaded.url;
      }
    }

    if (dto.evidenceType === 'chat_message') {
      if (!dto.chatMessageId) {
        throw new BadRequestException(
          'Informe o chatMessageId da mensagem a anexar como evidência.',
        );
      }
      const msg = await this.repository.findChatMessageForRequest(
        dto.chatMessageId,
        dispute.requestId,
      );
      if (!msg) {
        throw new NotFoundException(
          'Mensagem de chat não encontrada ou não pertence a esta solicitação de serviço.',
        );
      }
      description =
        description ||
        `Mensagem do chat (${msg.senderRole}): "${msg.content.slice(0, 300)}"`;
    }

    if (
      (dto.evidenceType === 'photo' || dto.evidenceType === 'document') &&
      !fileUrl
    ) {
      throw new BadRequestException(
        'Envie o ficheiro no campo "file" ou informe um "fileUrl" válido.',
      );
    }

    const evidence = await this.repository.addEvidence({
      disputeId: dispute.id,
      submittedByUserId: currentUser.sub,
      submittedByRole,
      evidenceType: dto.evidenceType,
      fileUrl,
      chatMessageId: dto.chatMessageId,
      description,
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'DISPUTE_EVIDENCE_ADDED',
      entity: 'DisputeEvidence',
      entityId: evidence.id,
      details: {
        disputeId: dispute.id,
        evidenceType: dto.evidenceType,
        hasFile: Boolean(fileUrl),
        chatMessageId: dto.chatMessageId || null,
      },
      ipAddress,
    });

    return {
      message: 'Evidência anexada à disputa com sucesso.',
      evidence,
    };
  }

  /**
   * Atualizar estado da disputa (aberta, em análise, escalada) — Admin / Suporte
   */
  async updateDisputeStatus(
    disputeId: string,
    dto: UpdateDisputeStatusDto,
    staffUser: JwtPayload,
    ipAddress?: string,
  ) {
    const dispute = await this.repository.findById(disputeId);
    if (!dispute) {
      throw new NotFoundException('Disputa não encontrada.');
    }

    if (dispute.status === 'resolved') {
      throw new BadRequestException(
        'Esta disputa já foi resolvida e não pode alterar de estado.',
      );
    }

    if (dto.status === 'escalated' && !dto.escalationReason) {
      throw new BadRequestException(
        'Informe o motivo de escalonamento (escalationReason) ao escalar uma disputa.',
      );
    }

    const updated = await this.repository.updateStatus(disputeId, {
      status: dto.status,
      assignedAdminId: dto.assignedAdminId || staffUser.sub,
      ...(dto.priority ? { priority: dto.priority } : {}),
      ...(dto.status === 'escalated'
        ? {
            escalatedAt: new Date(),
            escalationReason: dto.escalationReason?.trim(),
            priority: dto.priority || 'urgent',
          }
        : {}),
    });

    if (this.notificationsService) {
      const targets = [dispute.client, dispute.provider].filter((p) => Boolean(p?.userId));
      await this.notificationsService.notifyManyUsers(
        targets.map((p) => ({
          userId: p.userId!,
          type: 'dispute_status_updated',
          title: `Atualização na disputa: ${dto.status}`,
          body: `A disputa "${dispute.subject}" passou para o estado "${dto.status}".`,
          email: p.user?.email,
          data: { disputeId, status: dto.status },
        })),
      );
    }

    await this.auditService.log({
      userId: staffUser.sub,
      action:
        dto.status === 'escalated'
          ? 'DISPUTE_ESCALATED'
          : 'DISPUTE_STATUS_UPDATED',
      entity: 'Dispute',
      entityId: disputeId,
      details: {
        previousStatus: dispute.status,
        newStatus: dto.status,
        escalationReason: dto.escalationReason || null,
      },
      ipAddress,
    });

    return {
      message: `Estado da disputa atualizado para "${dto.status}".`,
      dispute: updated,
    };
  }

  /**
   * Fluxo de mediação e decisão final da disputa (Admin / Super Admin / Suporte / Financeiro)
   */
  async resolveDispute(
    disputeId: string,
    dto: ResolveDisputeDto,
    adminUser: JwtPayload,
    ipAddress?: string,
  ) {
    const dispute = await this.repository.findById(disputeId);
    if (!dispute) {
      throw new NotFoundException('Disputa não encontrada.');
    }

    if (dispute.status === 'resolved') {
      throw new BadRequestException('Esta disputa já foi resolvida anteriormente.');
    }

    if (dto.resolutionType === 'partial_refund' && !dto.resolutionAmount) {
      throw new BadRequestException(
        'Informe o valor (resolutionAmount) para decisão de reembolso parcial.',
      );
    }

    let financialActionResult: unknown = null;

    if (
      (dto.resolutionType === 'full_refund' ||
        dto.resolutionType === 'partial_refund') &&
      dispute.paymentId &&
      this.refundsService
    ) {
      financialActionResult = await this.refundsService.createRefund(
        {
          paymentId: dispute.paymentId,
          disputeId: dispute.id,
          amount:
            dto.resolutionType === 'partial_refund'
              ? dto.resolutionAmount
              : undefined,
          reason: `Resolução de disputa (${dispute.id}): ${dto.resolutionNote.trim()}`,
        },
        adminUser,
        ipAddress,
      );
    } else if (
      dto.resolutionType === 'release_to_provider' &&
      dispute.paymentId &&
      dispute.payment?.escrowStatus === 'held' &&
      this.paymentsService
    ) {
      financialActionResult = await this.paymentsService.releasePayment(
        dispute.paymentId,
        adminUser,
        ipAddress,
      );
    }

    const resolved = await this.repository.markResolved(dispute.id, {
      resolutionType: dto.resolutionType,
      resolutionAmount: dto.resolutionAmount ?? null,
      resolutionNote: dto.resolutionNote.trim(),
      resolvedBy: adminUser.sub,
    });

    // Notificar cliente e prestador (in-app + email + SMS crítico)
    if (this.notificationsService) {
      const recipients = [dispute.client, dispute.provider].filter((p) =>
        Boolean(p?.userId),
      );
      await this.notificationsService.notifyManyUsers(
        recipients.map((p) => ({
          userId: p.userId!,
          type: 'dispute_resolved',
          title: 'Disputa resolvida pela mediação',
          body: `A disputa "${dispute.subject}" foi concluída com decisão "${dto.resolutionType}". Parecer: ${dto.resolutionNote.trim()}`,
          email: p.user?.email,
          phone: p.user?.phone || p.phone || undefined,
          critical: true,
          data: {
            disputeId: dispute.id,
            resolutionType: dto.resolutionType,
            resolutionAmount: dto.resolutionAmount ?? null,
          },
        })),
      );
    }

    await this.auditService.log({
      userId: adminUser.sub,
      action: 'DISPUTE_RESOLVED',
      entity: 'Dispute',
      entityId: dispute.id,
      details: {
        requestId: dispute.requestId,
        paymentId: dispute.paymentId,
        resolutionType: dto.resolutionType,
        resolutionAmount: dto.resolutionAmount ?? null,
        resolutionNote: dto.resolutionNote.trim(),
      },
      ipAddress,
    });

    return {
      message: 'Disputa mediada e resolvida com sucesso.',
      dispute: resolved,
      financialAction: financialActionResult,
    };
  }

  /**
   * Histórico de disputas por utilizador (ou todas para equipa administrativa)
   */
  async listDisputes(query: QueryDisputesDto, currentUser: JwtPayload) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    let clientId: string | undefined;
    let providerId: string | undefined;
    let userIdFilter: string | undefined;

    if (currentUser.role === Role.CLIENT) {
      const profile = currentUser.profileId
        ? { id: currentUser.profileId }
        : await this.repository.findProfileByUserId(currentUser.sub);
      clientId = profile?.id;
    } else if (currentUser.role === Role.PROVIDER) {
      const profile = currentUser.profileId
        ? { id: currentUser.profileId }
        : await this.repository.findProfileByUserId(currentUser.sub);
      providerId = profile?.id;
    } else if (query.userId) {
      userIdFilter = query.userId;
    }

    const { items, total } = await this.repository.findMany({
      skip,
      take: limit,
      clientId,
      providerId,
      userId: userIdFilter,
      status: query.status,
      priority: query.priority,
    });

    return {
      data: items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async getDisputeById(id: string, currentUser: JwtPayload) {
    const dispute = await this.repository.findById(id);
    if (!dispute) {
      throw new NotFoundException('Disputa não encontrada.');
    }

    if (!isAdminStaffRole(currentUser.role)) {
      const isClient =
        dispute.client.userId === currentUser.sub ||
        dispute.clientId === currentUser.profileId;
      const isProvider =
        dispute.provider.userId === currentUser.sub ||
        dispute.providerId === currentUser.profileId;
      if (!isClient && !isProvider) {
        throw new ForbiddenException(
          'Acesso negado: não tem permissão para consultar esta disputa.',
        );
      }
    }

    return dispute;
  }
}
