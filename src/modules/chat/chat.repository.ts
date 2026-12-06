import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { sanitizePrismaSearchTerm } from '../../common/utils/search-sanitizer.util.js';
import { ChatRoom, ChatMessage, Prisma } from '../../generated/prisma/client.js';

@Injectable()
export class ChatRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Buscar sala de chat por ID (com opção de incluir soft-deleted para o Admin)
   */
  async findRoomById(id: string, includeDeleted = false) {
    const where: Prisma.ChatRoomWhereInput = { id };
    if (!includeDeleted) {
      where.deletedAt = null;
    }

    return this.prisma.chatRoom.findFirst({
      where,
      include: {
        client: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            userId: true,
            phone: true,
          },
        },
        provider: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            userId: true,
            phone: true,
            workArea: true,
          },
        },
        request: {
          select: {
            id: true,
            serviceName: true,
            status: true,
            priceAmount: true,
            currency: true,
            serviceDate: true,
            serviceTime: true,
            location: true,
          },
        },
      },
    });
  }

  /**
   * Buscar sala de chat pelo ID da solicitação de serviço
   */
  async findRoomByRequestId(requestId: string, includeDeleted = false) {
    const where: Prisma.ChatRoomWhereInput = { requestId };
    if (!includeDeleted) {
      where.deletedAt = null;
    }

    return this.prisma.chatRoom.findFirst({
      where,
      include: {
        client: true,
        provider: true,
      },
    });
  }

  /**
   * Listar salas de chat ativas para um utilizador (Cliente ou Prestador)
   */
  async findRoomsForUser(profileId: string, role: string) {
    const where: Prisma.ChatRoomWhereInput = {
      deletedAt: null, // Apenas salas ativas que não sofreram soft-delete
    };

    if (role === 'professional') {
      where.providerId = profileId;
    } else {
      where.clientId = profileId;
    }

    return this.prisma.chatRoom.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      include: {
        client: {
          select: { id: true, name: true, avatarUrl: true, phone: true },
        },
        provider: {
          select: { id: true, name: true, avatarUrl: true, phone: true, workArea: true },
        },
        request: {
          select: { id: true, serviceName: true, status: true, priceAmount: true },
        },
        messages: {
          take: 1,
          orderBy: { createdAt: 'desc' },
        },
      },
    });
  }

  /**
   * Listar todas as salas para o Administrador (inclui ativas e arquivadas/soft-deleted)
   */
  async findAllRoomsForAdmin(skip: number, take: number) {
    const [rooms, total] = await Promise.all([
      this.prisma.chatRoom.findMany({
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          client: {
            select: { id: true, name: true, avatarUrl: true, userId: true },
          },
          provider: {
            select: { id: true, name: true, avatarUrl: true, userId: true, workArea: true },
          },
          request: {
            select: { id: true, serviceName: true, status: true },
          },
          _count: {
            select: { messages: true },
          },
        },
      }),
      this.prisma.chatRoom.count(),
    ]);

    return { rooms, total };
  }

  /**
   * Criar sala de chat temporária vinculada à solicitação
   */
  async createRoom(data: {
    requestId: string;
    clientId: string;
    providerId: string;
  }): Promise<ChatRoom> {
    return this.prisma.chatRoom.create({
      data: {
        requestId: data.requestId,
        clientId: data.clientId,
        providerId: data.providerId,
        status: 'active',
      },
    });
  }

  /**
   * Gravar mensagem enviada no chat (texto ou imagem, com suporte a auto-flagging)
   */
  async createMessage(data: {
    chatRoomId: string;
    senderId: string;
    senderRole: string;
    content: string;
    messageType?: string;
    attachmentUrl?: string;
    isFlagged?: boolean;
    flagReason?: string;
    flaggedBy?: string;
    flaggedAt?: Date;
    moderationStatus?: string;
  }): Promise<ChatMessage> {
    const [message] = await Promise.all([
      this.prisma.chatMessage.create({
        data: {
          chatRoomId: data.chatRoomId,
          senderId: data.senderId,
          senderRole: data.senderRole,
          content: data.content.trim(),
          messageType: data.messageType || (data.attachmentUrl ? 'image' : 'text'),
          attachmentUrl: data.attachmentUrl,
          isFlagged: data.isFlagged ?? false,
          flagReason: data.flagReason,
          flaggedBy: data.flaggedBy,
          flaggedAt: data.flaggedAt,
          moderationStatus: data.moderationStatus || (data.isFlagged ? 'flagged' : 'clean'),
        },
      }),
      // Atualiza updatedAt da sala para ordenar conversas mais recentes
      this.prisma.chatRoom.update({
        where: { id: data.chatRoomId },
        data: { updatedAt: new Date() },
      }),
    ]);

    return message;
  }

  async findMessageById(id: string) {
    return this.prisma.chatMessage.findUnique({
      where: { id },
      include: {
        chatRoom: {
          include: {
            client: { select: { id: true, userId: true, name: true } },
            provider: { select: { id: true, userId: true, name: true } },
          },
        },
        sender: { select: { id: true, name: true, avatarUrl: true } },
      },
    });
  }

  async flagMessage(
    id: string,
    data: { reason: string; flaggedBy: string },
  ): Promise<ChatMessage> {
    return this.prisma.chatMessage.update({
      where: { id },
      data: {
        isFlagged: true,
        flagReason: data.reason,
        flaggedBy: data.flaggedBy,
        flaggedAt: new Date(),
        moderationStatus: 'flagged',
      },
    });
  }

  async moderateMessage(
    id: string,
    data: {
      decision: 'reviewed' | 'removed';
      moderatedBy: string;
      note?: string;
      redactedContent?: string;
    },
  ): Promise<ChatMessage> {
    return this.prisma.chatMessage.update({
      where: { id },
      data: {
        moderationStatus: data.decision,
        isFlagged: data.decision === 'removed',
        moderatedBy: data.moderatedBy,
        moderatedAt: new Date(),
        moderationNote: data.note,
        ...(data.redactedContent !== undefined
          ? { content: data.redactedContent, attachmentUrl: null }
          : {}),
      },
    });
  }

  /**
   * Painel Admin: acesso integral a todas as mensagens da plataforma (inclusive salas arquivadas)
   */
  async findAllMessagesForAdmin(params: {
    skip: number;
    take: number;
    roomId?: string;
    isFlagged?: boolean;
    moderationStatus?: string;
    search?: string;
  }) {
    const where: Prisma.ChatMessageWhereInput = {};
    if (params.roomId) where.chatRoomId = params.roomId;
    if (params.isFlagged !== undefined) where.isFlagged = params.isFlagged;
    if (params.moderationStatus) where.moderationStatus = params.moderationStatus;
    if (params.search) {
      const term = sanitizePrismaSearchTerm(params.search, 100);
      if (term) {
        where.content = { contains: term, mode: 'insensitive' };
      }
    }

    const [messages, total] = await Promise.all([
      this.prisma.chatMessage.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
        include: {
          sender: { select: { id: true, name: true, avatarUrl: true, userId: true } },
          chatRoom: {
            select: {
              id: true,
              requestId: true,
              status: true,
              deletedAt: true,
              request: { select: { id: true, serviceName: true, status: true } },
            },
          },
        },
      }),
      this.prisma.chatMessage.count({ where }),
    ]);

    return { messages, total };
  }

  /**
   * Listar mensagens de uma sala de chat
   */
  async findMessages(chatRoomId: string, skip: number, take: number): Promise<{
    messages: (ChatMessage & {
      sender: { id: string; name: string; avatarUrl: string | null };
    })[];
    total: number;
  }> {
    const [messages, total] = await Promise.all([
      this.prisma.chatMessage.findMany({
        where: { chatRoomId },
        skip,
        take,
        orderBy: { createdAt: 'asc' },
        include: {
          sender: {
            select: { id: true, name: true, avatarUrl: true },
          },
        },
      }),
      this.prisma.chatMessage.count({ where: { chatRoomId } }),
    ]);

    return { messages, total };
  }

  /**
   * Aplicar Soft-Delete à sala de chat temporária (chamado quando o serviço termina)
   */
  async softDeleteRoomByRequestId(requestId: string): Promise<ChatRoom | null> {
    const room = await this.prisma.chatRoom.findUnique({
      where: { requestId },
    });

    if (!room) return null;

    return this.prisma.chatRoom.update({
      where: { id: room.id },
      data: {
        status: 'closed',
        deletedAt: new Date(),
      },
    });
  }

  /**
   * Aplicar Soft-Delete por ID da sala
   */
  async softDeleteRoomById(id: string): Promise<ChatRoom> {
    return this.prisma.chatRoom.update({
      where: { id },
      data: {
        status: 'closed',
        deletedAt: new Date(),
      },
    });
  }
}
