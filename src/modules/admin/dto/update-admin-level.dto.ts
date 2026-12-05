import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role } from '../../../generated/prisma/client.js';

export class UpdateAdminLevelDto {
  @ApiProperty({
    example: Role.SUPPORT,
    enum: [Role.SUPER_ADMIN, Role.ADMIN, Role.SUPPORT, Role.FINANCIAL],
    description: 'Nível administrativo a atribuir ao utilizador',
  })
  @IsIn([Role.SUPER_ADMIN, Role.ADMIN, Role.SUPPORT, Role.FINANCIAL], {
    message:
      'Nível administrativo inválido. Utilize SUPER_ADMIN, ADMIN, SUPPORT ou FINANCIAL.',
  })
  role!: Role;

  @ApiPropertyOptional({
    example: 'Promoção para equipa de suporte e mediação de disputas.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
