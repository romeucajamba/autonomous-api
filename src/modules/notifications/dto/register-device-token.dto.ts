import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RegisterDeviceTokenDto {
  @ApiProperty({
    example: 'fcm_token_xyz123...',
    description: 'Token push do dispositivo (FCM / APNs / Web Push)',
  })
  @IsString()
  @IsNotEmpty({ message: 'O token do dispositivo é obrigatório.' })
  @MaxLength(512)
  token!: string;

  @ApiPropertyOptional({
    example: 'android',
    enum: ['ios', 'android', 'web'],
    default: 'web',
  })
  @IsOptional()
  @IsString()
  @IsIn(['ios', 'android', 'web'])
  platform?: 'ios' | 'android' | 'web' = 'web';
}
