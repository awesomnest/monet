import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module.js';
import type { FoodServiceCategoryDto } from './food-service-category.dto.js';

@Injectable()
export class FoodServiceCategoryService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.$queryRaw<FoodServiceCategoryDto[]>`
      SELECT category.id, category.name_en AS "nameEn", category.name_sk AS "nameSk",
             category.parent_id AS "parentId", approval.category_id IS NOT NULL AS approved
      FROM categories AS category
      LEFT JOIN service_food_categories AS approval ON approval.category_id = category.id
      WHERE category.deleted_at IS NULL
      ORDER BY category.sort_order, category.name_sk, category.id
    `;
  }

  async setApproval(categoryId: string, approved: boolean, actorId: string): Promise<void> {
    const [result] = await this.prisma.$queryRaw<{ status: string }[]>`
      SELECT food_set_category_approval(${actorId}::uuid, ${categoryId}::uuid, ${approved}::boolean) AS status
    `;
    switch (result?.status) {
      case 'ok': return;
      case 'not_found': throw new NotFoundException();
      case 'forbidden': throw new ForbiddenException();
      default: throw new Error('Unexpected food category approval status');
    }
  }
}
