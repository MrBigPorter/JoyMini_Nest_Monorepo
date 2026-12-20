import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { DecimalToString } from '@api/common/dto/transforms';
import {
  PROMOTION_SELECTIONS,
  PromotionReasonCode,
  PromotionSelection,
} from '@api/client/orders/promotion-policy';

export class CheckoutPromotionReasonDto {
  @ApiProperty({
    description: 'Machine-readable reason code',
    example: 'COUPON_NOT_SELECTED_FLASH_BETTER',
    type: String,
  })
  code!: PromotionReasonCode;

  @ApiProperty({
    description: 'Human-readable reason message',
    example: 'Coupon was not applied because the flash sale price is lower.',
    type: String,
  })
  message!: string;
}

export class CheckoutPromotionDto {
  @ApiProperty({
    description: 'Selected promotion plan',
    enum: PROMOTION_SELECTIONS,
    example: 'coupon',
  })
  selected!: PromotionSelection;

  @ApiProperty({
    description: 'Pre-discount amount of the selected plan (Decimal string)',
    example: '100.00',
    type: String,
  })
  @DecimalToString()
  originalAmount!: string;

  @ApiProperty({
    description: 'Coupon discount amount (Decimal string)',
    example: '20.00',
    type: String,
  })
  @DecimalToString()
  couponAmount!: string;

  @ApiProperty({
    description: 'Coin discount amount (Decimal string)',
    example: '0.00',
    type: String,
  })
  @DecimalToString()
  coinAmount!: string;

  @ApiProperty({
    description: 'Final payable amount (Decimal string)',
    example: '80.00',
    type: String,
  })
  @DecimalToString()
  finalAmount!: string;

  @ApiProperty({
    description: 'Valid promotions not applied (e.g. mutual exclusion)',
    type: [CheckoutPromotionReasonDto],
  })
  unappliedReasons!: CheckoutPromotionReasonDto[];
}

export class CheckoutPreviewResponseDto extends CheckoutPromotionDto {}

export class CheckoutResponseDto {
  @ApiProperty({ description: 'Order Id', example: '1', type: String })
  orderId!: string;
  @ApiProperty({
    description: 'Order Number',
    example: 'ORD123456789',
    type: String,
  })
  orderNo!: string;
  @ApiPropertyOptional({
    description: 'Group ID if applicable',
    example: 'groupId123',
    type: String,
    required: false,
  })
  groupId?: string;
  @ApiProperty({
    description: 'List of lottery ticket numbers purchased',
    example: ['LT123456', 'LT123457'],
    type: [String],
  })
  lotteryTickets!: string[];
  @ApiProperty({
    description: 'Amount of activity coins used',
    example: 0,
    type: Number,
  })
  activityCoin!: number;
  @ApiProperty({
    description: 'Indicates if the user was already in the group purchase',
    example: false,
    type: Boolean,
  })
  alreadyInGroup!: boolean;
  @ApiProperty({
    description: 'Indicates if the user is the group owner',
    example: false,
    type: Boolean,
  })
  isGroupOwner!: number;
  @ApiPropertyOptional({
    description: 'Applied promotion details and unapplied reasons',
    type: () => CheckoutPromotionDto,
    required: false,
  })
  @Type(() => CheckoutPromotionDto)
  promotion?: CheckoutPromotionDto;
}
