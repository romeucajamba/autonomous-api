import { Controller, Get, Res, HttpStatus, Version } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { AppService } from './app.service.js';

@ApiTags('Saúde do Sistema')
@SkipThrottle()
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  @ApiOperation({
    summary: 'Informações e status da API (v1 / retrocompatível)',
    description: 'Devolve o nome do serviço, ambiente em execução e versão da API.',
  })
  @ApiResponse({
    status: 200,
    description: 'Informações gerais da API.',
  })
  getInfo() {
    return this.appService.getInfo();
  }

  @Version('2')
  @Get('info')
  @ApiOperation({
    summary: 'Informações e capacidades de segurança da API (v2)',
    description:
      'Endpoint versionado (/v2/info) demonstrando evolução de contrato sem quebrar clientes existentes na /v1.',
  })
  @ApiResponse({
    status: 200,
    description: 'Informações da API v2 com metadados de versionamento e segurança.',
  })
  getInfoV2() {
    return {
      ...this.appService.getInfo(),
      apiVersion: 'v2',
      supportedVersions: ['v1', 'v2'],
      security: {
        helmet: true,
        inputSanitization: true,
        massAssignmentProtection: true,
        hmacWebhooks: true,
        dualKeyRotation: true,
      },
    };
  }

  @Get('api/health')
  @ApiOperation({
    summary: 'Health check completo (PostgreSQL, Redis e Filas BullMQ)',
    description:
      'Verifica a conectividade, latência e operabilidade da base de dados relacional (PostgreSQL), Redis e filas assíncronas BullMQ. Retorna 200 se saudável ou 503 se degradado.',
  })
  @ApiResponse({
    status: 200,
    description: 'Todos os serviços dependentes estão operacionais (status: healthy).',
  })
  @ApiResponse({
    status: 503,
    description: 'Um ou mais serviços dependentes estão inacessíveis (status: degraded).',
  })
  async getHealth(@Res() res: Response) {
    const health = await this.appService.checkHealth();
    const statusCode =
      health.status === 'healthy'
        ? HttpStatus.OK
        : HttpStatus.SERVICE_UNAVAILABLE;

    return res.status(statusCode).json(health);
  }

  @Get('api/health/live')
  @ApiOperation({
    summary: 'Liveness Probe (Processo vivo)',
    description:
      'Sonda rápida sem dependências externas usada por Docker, Kubernetes ou Coolify para verificar se o processo Node.js está vivo.',
  })
  @ApiResponse({ status: 200, description: 'Processo vivo e responsivo.' })
  getLiveness() {
    return this.appService.checkLiveness();
  }

  @Get('api/health/ready')
  @ApiOperation({
    summary: 'Readiness Probe (Pronto para receber tráfego)',
    description:
      'Verifica conectividade com PostgreSQL, Redis e filas BullMQ antes de rotear tráfego HTTP para esta instância. Retorna 200 (ready) ou 503 (not_ready).',
  })
  @ApiResponse({ status: 200, description: 'Instância pronta para receber tráfego.' })
  @ApiResponse({ status: 503, description: 'Instância indisponível / dependências offline.' })
  async getReadiness(@Res() res: Response) {
    const readiness = await this.appService.checkReadiness();
    const statusCode = readiness.ready
      ? HttpStatus.OK
      : HttpStatus.SERVICE_UNAVAILABLE;

    return res.status(statusCode).json(readiness);
  }
}
