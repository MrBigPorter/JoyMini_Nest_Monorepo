import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class PendingConfirmQueryDto {
  @ApiProperty({
    description: 'Conversation id to recover the pending confirm action for',
    type: String,
  })
  @IsString()
  @IsNotEmpty()
  conversationId!: string;
}
