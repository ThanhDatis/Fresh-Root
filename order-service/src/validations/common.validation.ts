import { z } from 'zod';

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

export const objectIdSchema = (field: string) =>
  z.string().regex(objectIdRegex, `${field} không hợp lệ`);

// Thời điểm lọc phải có múi giờ (VD 2026-11-01T00:00:00+07:00) để không lệch ngày giữa FE và server
export const dateTimeQuerySchema = z.iso
  .datetime({ offset: true, error: 'Thời gian phải theo ISO 8601 có múi giờ' })
  .transform((value) => new Date(value));

// Dùng chung cho mọi query danh sách: z.object({ ...paginationQueryShape, ... })
export const paginationQueryShape = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

export function isValidDateRange(
  from: Date | undefined,
  to: Date | undefined,
): boolean {
  return from === undefined || to === undefined || from <= to;
}
