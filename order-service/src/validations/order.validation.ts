import { z } from 'zod';

import {
  FUND_TYPES,
  ORDER_HISTORY_STATUSES,
  ORDER_MAX_ITEMS,
  ORDER_SORTS,
  PAYMENT_METHODS,
  REFUND_METHODS,
  RETURN_REASONS,
  RETURN_STATUSES,
  SALE_MODES,
} from '../constants/order.constants';
import { hasValidQuantityPrecision } from '../utils/money';
import {
  dateTimeQuerySchema,
  isValidDateRange,
  objectIdSchema,
  paginationQueryShape,
} from './common.validation';

// Body JSON: dùng z.number() (không coerce) để chuỗi "2" không lọt qua thành số
const quantitySchema = z
  .number()
  .positive('Số lượng phải lớn hơn 0')
  .refine(hasValidQuantityPrecision, 'Số lượng tối đa 3 chữ số thập phân');

const moneySchema = z
  .number()
  .int('Số tiền phải là số nguyên (VNĐ)')
  .nonnegative('Số tiền không được âm');

// Giá KHÔNG nằm trong body — BE luôn tự lấy giá từ product-service
const newItemSchema = z.object({
  productId: objectIdSchema('productId'),
  unitName: z.string().trim().min(1, 'unitName không được để trống'),
  quantity: quantitySchema,
  lineDiscount: moneySchema.default(0),
});

// Khi sửa nháp: dòng có _id = dòng cũ (giữ snapshot giá), không có _id = dòng mới.
// lineDiscount KHÔNG có default ở đây: dòng cũ bỏ trống → giữ giảm giá cũ (tránh vô tình xóa về 0), dòng mới bỏ trống → 0
const draftItemSchema = newItemSchema.extend({
  _id: objectIdSchema('_id').optional(),
  lineDiscount: moneySchema.optional(),
});

// Một hóa đơn không có 2 dòng cùng productId + unitName (FE gộp số lượng khi quét lại),
// và không lặp _id của dòng cũ
function checkDuplicateItems(
  items: ReadonlyArray<{
    productId: string;
    unitName: string;
    _id?: string | undefined;
  }>,
  ctx: z.RefinementCtx,
): void {
  const seenLines = new Set<string>();
  const seenIds = new Set<string>();
  items.forEach((item, index) => {
    const lineKey = `${item.productId}::${item.unitName}`;
    if (seenLines.has(lineKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['items', index],
        message:
          'Trùng sản phẩm + đơn vị tính với một dòng khác — hãy gộp số lượng',
      });
    }
    seenLines.add(lineKey);

    if (item._id !== undefined) {
      if (seenIds.has(item._id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', index, '_id'],
          message: '_id bị lặp',
        });
      }
      seenIds.add(item._id);
    }
  });
}

// Create draft order schema — cho phép nháp rỗng (POS mở tab mới trước khi quét hàng)
export const createOrderSchema = z
  .object({
    saleMode: z.enum(SALE_MODES),
    customerId: objectIdSchema('customerId').nullable().optional(),
    note: z.string().trim().max(500).optional(),
    orderDiscount: moneySchema.default(0),
    items: z
      .array(newItemSchema)
      .max(ORDER_MAX_ITEMS, `Tối đa ${ORDER_MAX_ITEMS} dòng`)
      .default([]),
  })
  .superRefine((data, ctx) => checkDuplicateItems(data.items, ctx));
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type NewOrderItemInput = z.infer<typeof newItemSchema>;

// Update draft order schema — items (nếu gửi) THAY THẾ toàn bộ danh sách dòng; customerId: null = bỏ chọn khách
export const updateOrderSchema = z
  .object({
    saleMode: z.enum(SALE_MODES).optional(),
    customerId: objectIdSchema('customerId').nullable().optional(),
    note: z.string().trim().max(500).optional(),
    orderDiscount: moneySchema.optional(),
    items: z
      .array(draftItemSchema)
      .max(ORDER_MAX_ITEMS, `Tối đa ${ORDER_MAX_ITEMS} dòng`)
      .optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Phải gửi ít nhất một trường cần sửa',
  })
  .superRefine((data, ctx) => {
    if (data.items !== undefined) {
      checkDuplicateItems(data.items, ctx);
    }
  });
export type UpdateOrderInput = z.infer<typeof updateOrderSchema>;
export type DraftOrderItemInput = z.infer<typeof draftItemSchema>;

// Confirm order schema — fundType do BE suy ra từ paymentMethod; amountReceived chỉ dùng khi trả tiền mặt
export const confirmOrderSchema = z
  .object({
    paymentMethod: z.enum(PAYMENT_METHODS),
    amountReceived: moneySchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.paymentMethod === 'cash' && data.amountReceived === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['amountReceived'],
        message: 'Thanh toán tiền mặt phải nhập số tiền khách đưa',
      });
    }
  });
export type ConfirmOrderInput = z.infer<typeof confirmOrderSchema>;

// List orders query schema — luôn chỉ gồm completed/cancelled; employeeId chỉ có tác dụng với Admin
export const listOrdersQuerySchema = z
  .object({
    ...paginationQueryShape,
    from: dateTimeQuerySchema.optional(),
    to: dateTimeQuerySchema.optional(),
    status: z.enum(ORDER_HISTORY_STATUSES).optional(),
    returnStatus: z.enum(RETURN_STATUSES).optional(),
    paymentMethod: z.enum(PAYMENT_METHODS).optional(),
    customerId: objectIdSchema('customerId').optional(),
    employeeId: objectIdSchema('employeeId').optional(),
    search: z.string().trim().min(1).optional(),
    sort: z.enum(ORDER_SORTS).default('-confirmedAt'),
  })
  .refine((q) => isValidDateRange(q.from, q.to), {
    message: 'from phải trước hoặc bằng to',
    path: ['from'],
  });
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

// Cancel order schema (Admin) — lý do bắt buộc để truy vết
export const cancelOrderSchema = z.object({
  cancelReason: z
    .string()
    .trim()
    .min(1, 'Phải nhập lý do hủy hóa đơn')
    .max(500),
});
export type CancelOrderInput = z.infer<typeof cancelOrderSchema>;

// Return order schema — requestId do FE sinh (UUID) cho MỖI lần bấm "Trả hàng", gửi lại đúng requestId khi retry
export const returnOrderSchema = z
  .object({
    requestId: z.uuid('requestId phải là UUID'),
    items: z
      .array(
        z.object({
          orderItemId: objectIdSchema('orderItemId'),
          quantity: quantitySchema,
        }),
      )
      .min(1, 'Phải chọn ít nhất 1 dòng để trả')
      .max(ORDER_MAX_ITEMS, `Tối đa ${ORDER_MAX_ITEMS} dòng`),
    reason: z.enum(RETURN_REASONS),
    reasonNote: z.string().trim().max(500).optional(),
    refundMethod: z.enum(REFUND_METHODS),
    // Chỉ dùng khi refundMethod = cash; bỏ trống → lấy theo quỹ đã nhận tiền lúc thanh toán
    refundFundType: z.enum(FUND_TYPES).optional(),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    data.items.forEach((item, index) => {
      if (seen.has(item.orderItemId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', index, 'orderItemId'],
          message: 'Mỗi dòng chỉ được xuất hiện 1 lần — hãy gộp số lượng',
        });
      }
      seen.add(item.orderItemId);
    });

    if (data.reason === 'other' && !data.reasonNote) {
      ctx.addIssue({
        code: 'custom',
        path: ['reasonNote'],
        message: 'Lý do "Khác" phải kèm ghi chú',
      });
    }
  });
export type ReturnOrderInput = z.infer<typeof returnOrderSchema>;
