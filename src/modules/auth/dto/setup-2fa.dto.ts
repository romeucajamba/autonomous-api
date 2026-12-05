import { IsIn, IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class Setup2faDto {
  @ApiPropertyOptional({
    example: 'totp',
    enum: ['totp', 'sms'],
    default: 'totp',
    description:
      'Método 2FA: "totp" (Google Authenticator / Authy) ou "sms" (código de 6 dígitos via SMS)',
  })
  @IsOptional()
  @IsString()
  @IsIn(['totp', 'sms'], { message: 'Método 2FA inválido. Utilize "totp" ou "sms".' })
  method?: 'totp' | 'sms' = 'totp';
}
