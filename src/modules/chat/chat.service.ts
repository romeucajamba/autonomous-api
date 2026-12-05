import {
  Injectable,
  Optional,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { ChatRepository } from './chat.repository.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ImageUploadService } from '../../infra/upload/image/image-upload.service.js';
import { SendMessageDto } from './dto/send-message.dto.js';
import { QueryChatMessagesDto } from './dto/query-chat.dto.js';
import {
  FlagMessageDto,
  ModerateMessageDto,
} from './dto/moderate-message.dto.js';
import { QueryAdminMessagesDto } from './dto/query-admin-messages.dto.js';
import { Role } from '../../generated/prisma/client.js';
import { JwtPayload } from '../../common/types/jwt-payload.type.js';

const SUSPICIOUS_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(pagar\s+por\s+fora|fora\s+da\s+plataforma|sem\s+comiss[aã]o|cancela\s+na\s+app)\b/i,
    reason: 'Suspeita de tentativa de evasão de pagamento fora da plataforma.',
  },
  {
    pattern: /\bAO06\d{15,21}\b/i,
    reason: 'Partilha direta de IBAN bancário no chat temporário.',
  },
  {
    pattern: /\b(burla|golpe|amea[cç]a|estelionato|fraude)\b/i,
    reason: 'Termo de risco/abuso detetado automaticamente.',
  },
];

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly repository: ChatRepository,
    private readonly auditService: AuditService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly imageUploadService?: ImageUploadService,
  ) {}

  private detectSuspiciousContent(content: string): {
    isFlagged: boolean;
    reason?: string;
  } {
    for (const rule of SUSPICIOUS_PATTERNS) {
      if (rule.pattern.test(content)) {
        return { isFlagged: true, reason: rule.reason };
      }
    }
    return { isFlagged: false };
  }

  /**
   * Listar salas de chat temporárias ativas do utilizador autenticado
   */
  async getMyRooms(currentUser: JwtPayload) {
    const role = currentUser.role === Role.PROVIDER ? 'professional' : 'client';
    const profileId = currentUser.profileId || currentUser.sub;

    return this.repository.findRoomsForUser(profileId, role);
  }

  /**
   * Obter detalhes da sala de chat (valida participação ou privilégio ADMIN)
   */
  async getRoomById(roomId: string, currentUser: JwtPayload) {
    const isAdmin = currentUser.role === Role.ADMIN;
    const room = await this.repository.findRoomById(roomId, isAdmin);

    if (!room) {
      throw new NotFoundException('Sala de chat não encontrada ou já encerrada.');
    }

    if (!isAdmin) {
      const isClient =
        room.client.userId === currentUser.sub ||
        room.clientId === currentUser.profileId;
      const isProvider =
        room.provider.userId === currentUser.sub ||
        room.providerId === currentUser.profileId;

      if (!isClient && !isProvider) {
        throw new ForbiddenException(
          'Acesso negado: não tem permissão para aceder a esta conversa.',
        );
      }
    }

    return room;
  }

  /**
   * Obter mensagens da sala de chat temporária
   */
  async getMessages(
    roomId: string,
    query: QueryChatMessagesDto,
    currentUser: JwtPayload,
  ) {
    // Garante que o utilizador tem permissão de leitura
    await this.getRoomById(roomId, currentUser);

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
    const skip = (page - 1) * limit;

    const { messages, total } = await this.repository.findMessages(
      roomId,
      skip,
      limit,
    );

    return {
      data: messages,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Enviar mensagem no chat temporário (Bloqueado se tiver sofrido soft-delete)
   */
  async sendMessage(
    roomId: string,
    dto: SendMessageDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    // Busca a sala (inclusive se fechada, para validar o motivo exato)
    const room = await this.repository.findRoomById(roomId, true);
    if (!room) {
      throw new NotFoundException('Sala de chat não encontrada.');
    }

    // Validação estrita de Soft-delete
    if (room.deletedAt !== null || room.status === 'closed') {
      throw new BadRequestException(
        'Este chat temporário foi encerrado com a finalização do serviço prestado. Não é possível enviar novas mensagens.',
      );
    }

    let senderId: string;
    let senderRole: string;

    const isClient =
      room.client.userId === currentUser.sub ||
      room.clientId === currentUser.profileId;
    const isProvider =
      room.provider.userId === currentUser.sub ||
      room.providerId === currentUser.profileId;

    if (isClient) {
      senderId = room.clientId;
      senderRole = 'client';
    } else if (isProvider) {
      senderId = room.providerId;
      senderRole = 'provider';
    } else if (currentUser.role === Role.ADMIN) {
      senderId = room.clientId;
      senderRole = 'admin';
    } else {
      throw new ForbiddenException(
        'Acesso negado: apenas o cliente e o prestador vinculados a este serviço podem trocar mensagens.',
      );
    }

    const suspicious = this.detectSuspiciousContent(dto.content);
    const messageType =
      dto.messageType || (dto.attachmentUrl ? 'image' : 'text');

    const message = await this.repository.createMessage({
      chatRoomId: roomId,
      senderId,
      senderRole,
      content: dto.content,
      messageType,
      ...(dto.attachmentUrl ? { attachmentUrl: dto.attachmentUrl } : {}),
      ...(suspicious.isFlagged
        ? {
            isFlagged: true,
            flagReason: suspicious.reason,
            flaggedBy: 'system_auto_moderation',
            flaggedAt: new Date(),
            moderationStatus: 'flagged',
          }
        : {}),
    });

    if (suspicious.isFlagged) {
      this.logger.warn(
        `[CHAT_AUTO_FLAG] Mensagem suspeita ${message.id} sinalizada na sala ${roomId}: ${suspicious.reason}`,
      );
    }

    // Enviar notificação push ao destinatário da mensagem
    if (this.notificationsService) {
      const recipientUserId =
        senderRole === 'client'
          ? room.provider?.userId
          : senderRole === 'provider'
            ? room.client?.userId
            : undefined;
      if (recipientUserId) {
        const senderName =
          senderRole === 'client'
            ? room.client?.name || currentUser.name || 'Cliente'
            : room.provider?.name || currentUser.name || 'Prestador';
        await this.notificationsService.notifyUser({
          userId: recipientUserId,
          type: 'chat_message',
          title: `Nova mensagem de ${senderName}`,
          body:
            messageType === 'image'
              ? `📷 Enviou uma imagem${dto.content ? `: ${dto.content.slice(0, 80)}` : ''}`
              : dto.content.slice(0, 120),
          data: {
            roomId,
            requestId: room.requestId,
            messageId: message.id,
            messageType,
          },
        });
      }
    }

    this.logger.log(
      `[CHAT_MESSAGE] Mensagem enviada na sala ${roomId} por ${senderRole} (${currentUser.sub}) | Tipo: ${messageType} | Flagged: ${suspicious.isFlagged} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'CHAT_MESSAGE_SENT',
      entity: 'ChatMessage',
      entityId: message.id,
      details: {
        chatRoomId: roomId,
        senderRole,
        messageType,
        hasAttachment: Boolean(dto.attachmentUrl),
        autoFlagged: suspicious.isFlagged,
        requestId: room.requestId,
      },
      ipAddress,
    });

    return message;
  }

  /**
   * Envio direto de imagem (foto do problema) no chat temporário
   */
  async sendImageMessage(
    roomId: string,
    file: Express.Multer.File | undefined,
    caption: string | undefined,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    if (!this.imageUploadService) {
      throw new BadRequestException('Serviço de upload de imagens não disponível.');
    }

    const uploaded = await this.imageUploadService.saveImage(file, 'chat');
    return this.sendMessage(
      roomId,
      {
        content: caption?.trim() || 'Foto enviada',
        attachmentUrl: uploaded.url,
        messageType: 'image',
      },
      currentUser,
      ipAddress,
    );
  }

  /**
   * Denunciar / sinalizar mensagem suspeita para revisão administrativa
   */
  async flagMessage(
    messageId: string,
    dto: FlagMessageDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const message = await this.repository.findMessageById(messageId);
    if (!message) {
      throw new NotFoundException('Mensagem de chat não encontrada.');
    }

    const isAdmin = currentUser.role === Role.ADMIN;
    const isClient =
      message.chatRoom.client.userId === currentUser.sub ||
      message.chatRoom.clientId === currentUser.profileId;
    const isProvider =
      message.chatRoom.provider.userId === currentUser.sub ||
      message.chatRoom.providerId === currentUser.profileId;

    if (!isAdmin && !isClient && !isProvider) {
      throw new ForbiddenException(
        'Acesso negado: apenas participantes da conversa podem sinalizar esta mensagem.',
      );
    }

    const updated = await this.repository.flagMessage(messageId, {
      reason: dto.reason.trim(),
      flaggedBy: currentUser.sub,
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'CHAT_MESSAGE_FLAGGED',
      entity: 'ChatMessage',
      entityId: messageId,
      details: {
        chatRoomId: message.chatRoomId,
        reason: dto.reason.trim(),
      },
      ipAddress,
    });

    return {
      message: 'Mensagem sinalizada para moderação administrativa com sucesso.',
      chatMessage: updated,
    };
  }

  /**
   * Painel Admin: acesso integral a todas as mensagens (filtrável por sinalizadas/suspeitas)
   */
  async adminListAllMessages(query: QueryAdminMessagesDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
    const skip = (page - 1) * limit;

    const { messages, total } = await this.repository.findAllMessagesForAdmin({
      skip,
      take: limit,
      roomId: query.roomId,
      isFlagged: query.isFlagged,
      moderationStatus: query.moderationStatus,
      search: query.search,
    });

    return {
      data: messages,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Painel Admin: moderar mensagem sinalizada (marcar como revista ou remover conteúdo)
   */
  async adminModerateMessage(
    messageId: string,
    dto: ModerateMessageDto,
    adminUser: JwtPayload,
    ipAddress?: string,
  ) {
    const existing = await this.repository.findMessageById(messageId);
    if (!existing) {
      throw new NotFoundException('Mensagem de chat não encontrada.');
    }

    const updated = await this.repository.moderateMessage(messageId, {
      decision: dto.decision,
      moderatedBy: adminUser.sub,
      note: dto.note?.trim(),
      ...(dto.decision === 'removed'
        ? { redactedContent: '[Mensagem removida pela moderação da plataforma]' }
        : {}),
    });

    await this.auditService.log({
      userId: adminUser.sub,
      action: 'CHAT_MESSAGE_MODERATED',
      entity: 'ChatMessage',
      entityId: messageId,
      details: {
        decision: dto.decision,
        note: dto.note || null,
        chatRoomId: existing.chatRoomId,
      },
      ipAddress,
    });

    return {
      message:
        dto.decision === 'removed'
          ? 'Mensagem removida pela moderação com sucesso.'
          : 'Mensagem revista e marcada como analisada.',
      chatMessage: updated,
    };
  }

  /**
   * Encerrar sala de chat com Soft-Delete ao fechar/concluir o serviço prestado
   */
  async closeAndSoftDeleteRoom(requestId: string, reason?: string) {
    const room = await this.repository.softDeleteRoomByRequestId(requestId);
    if (!room) return null;

    this.logger.log(
      `[CHAT_CLOSED_SOFTDELETE] Sala de chat ${room.id} vinculada à solicitação ${requestId} foi encerrada e arquivada via soft-delete.`,
    );

    await this.auditService.log({
      action: 'CHAT_ROOM_SOFT_DELETED',
      entity: 'ChatRoom',
      entityId: room.id,
      details: {
        requestId,
        reason: reason || 'Serviço concluído',
        deletedAt: room.deletedAt,
      },
    });

    return room;
  }

  /**
   * Painel de Moderação do Administrador: Listar todas as salas (mesmo encerradas)
   */
  async adminListAllRooms(query: QueryChatMessagesDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const { rooms, total } = await this.repository.findAllRoomsForAdmin(
      skip,
      limit,
    );

    return {
      data: rooms,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Painel de Moderação do Administrador: Consultar mensagens arquivadas de qualquer sala
   */
  async adminGetRoomMessages(roomId: string, query: QueryChatMessagesDto) {
    const room = await this.repository.findRoomById(roomId, true);
    if (!room) {
      throw new NotFoundException('Sala de chat não encontrada.');
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 100));
    const skip = (page - 1) * limit;

    const { messages, total } = await this.repository.findMessages(
      roomId,
      skip,
      limit,
    );

    return {
      room,
      messages: {
        data: messages,
        meta: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit) || 1,
        },
      },
    };
  }
}
