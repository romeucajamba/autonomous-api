import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';

@Injectable()
export class DisputesRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findProfileByUserId(userId: string) {
    return this.prisma.profile.findUnique({ where: { userId } });
  }

  async findRequestForDispute(requestId: string) {
    return this.prisma.request.findUnique({
      where: { id: requestId },
      include: {
        client: {
          include: { user: { select: { id: true, email: true, phone: true } } },
        },
        provider: {
          include: { user: { select: { id: true, email: true, phone: true } } },
        },
        payments: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        disputes: {
          where: { status: { in: ['open', 'in_review', 'escalated'] } },
        },
      },
    });
  }

  async findChatMessageForRequest(chatMessageId: string, requestId: string) {
    return this.prisma.chatMessage.findFirst({
      where: {
        id: chatMessageId,
        chatRoom: { requestId },
      },
      select: { id: true, content: true, senderRole: true, createdAt: true },
    });
  }

  async createDispute(data: {
    requestId: string;
    paymentId?: string | null;
    openedByUserId: string;
    openedByRole: 'client' | 'provider';
    clientId: string;
    providerId: string;
    category: string;
    subject: string;
    description: string;
    priority: string;
    initialEvidences: Array<{
      submittedByUserId: string;
      submittedByRole: string;
      evidenceType: string;
      fileUrl?: string;
      chatMessageId?: string;
      description?: string;
    }>;
  }) {
    return this.prisma.dispute.create({
      data: {
        requestId: data.requestId,
        paymentId: data.paymentId || null,
        openedByUserId: data.openedByUserId,
        openedByRole: data.openedByRole,
        clientId: data.clientId,
        providerId: data.providerId,
        category: data.category,
        subject: data.subject,
        description: data.description,
        priority: data.priority,
        status: 'open',
        ...(data.initialEvidences.length > 0
          ? {
              evidences: {
                create: data.initialEvidences,
              },
            }
          : {}),
      },
      include: {
        evidences: true,
        request: { select: { id: true, serviceName: true, status: true, priceAmount: true } },
        client: { select: { id: true, name: true, userId: true } },
        provider: { select: { id: true, name: true, userId: true, workArea: true } },
      },
    });
  }

  async findById(id: string) {
    return this.prisma.dispute.findUnique({
      where: { id },
      include: {
        evidences: { orderBy: { createdAt: 'asc' } },
        request: {
          select: {
            id: true,
            serviceName: true,
            status: true,
            priceAmount: true,
            agreedAmount: true,
            escrowStatus: true,
          },
        },
        payment: true,
        client: {
          include: { user: { select: { id: true, email: true, phone: true } } },
        },
        provider: {
          include: { user: { select: { id: true, email: true, phone: true } } },
        },
        openedBy: { select: { id: true, name: true, email: true, role: true } },
        refunds: true,
      },
    });
  }

  async addEvidence(data: {
    disputeId: string;
    submittedByUserId: string;
    submittedByRole: string;
    evidenceType: string;
    fileUrl?: string;
    chatMessageId?: string;
    description?: string;
  }) {
    return this.prisma.disputeEvidence.create({ data });
  }

  async updateStatus(
    id: string,
    data: {
      status: string;
      assignedAdminId?: string;
      priority?: string;
      escalationReason?: string;
      escalatedAt?: Date;
    },
  ) {
    return this.prisma.dispute.update({
      where: { id },
      data,
    });
  }

  async markResolved(
    id: string,
    data: {
      resolutionType: string;
      resolutionAmount?: number | null;
      resolutionNote: string;
      resolvedBy: string;
    },
  ) {
    return this.prisma.dispute.update({
      where: { id },
      data: {
        status: 'resolved',
        resolutionType: data.resolutionType,
        resolutionAmount: data.resolutionAmount ?? null,
        resolutionNote: data.resolutionNote,
        resolvedBy: data.resolvedBy,
        resolvedAt: new Date(),
      },
      include: {
        evidences: true,
        refunds: true,
      },
    });
  }

  async findMany(params: {
    skip: number;
    take: number;
    clientId?: string;
    providerId?: string;
    userId?: string;
    status?: string;
    priority?: string;
  }) {
    const where: Prisma.DisputeWhereInput = {};
    if (params.clientId) where.clientId = params.clientId;
    if (params.providerId) where.providerId = params.providerId;
    if (params.userId) {
      where.OR = [
        { openedByUserId: params.userId },
        { clientId: params.userId },
        { providerId: params.userId },
        { client: { userId: params.userId } },
        { provider: { userId: params.userId } },
      ];
    }
    if (params.status) where.status = params.status;
    if (params.priority) where.priority = params.priority;

    const [items, total] = await Promise.all([
      this.prisma.dispute.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        include: {
          request: { select: { id: true, serviceName: true, status: true, priceAmount: true } },
          client: { select: { id: true, name: true } },
          provider: { select: { id: true, name: true, workArea: true } },
          _count: { select: { evidences: true } },
        },
      }),
      this.prisma.dispute.count({ where }),
    ]);

    return { items, total };
  }
}
