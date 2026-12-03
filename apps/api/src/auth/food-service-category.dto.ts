import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class FoodServiceCategoryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  nameEn!: string;

  @ApiProperty()
  nameSk!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  parentId!: string | null;

  @ApiProperty()
  approved!: boolean;
}

export class SetFoodServiceCategoryApprovalDto {
  @ApiProperty()
  @IsBoolean()
  approved!: boolean;
}
