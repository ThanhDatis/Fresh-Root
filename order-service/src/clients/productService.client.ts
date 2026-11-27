import { z } from 'zod';

import { env } from '../config/env.config';
import { logger } from '../config/logger.config';
import type { ServiceCallContext } from '../utils/requestContext';

const BASE_URL = env.PRODUCT_SERVICE_URL.replace(/\/+$/, '');

export type StockAdjustType = 'sale' | 'sale_return';

export interface StockAdjustItem {
  productId: string;
  unitName: string;
  quantity: number;
}

// ---------- Hình dạng response của product-service (chỉ lấy field order-service cần) ----------
const productWithUnitsSchema = z.object({
  data: z.object({
    product: z.object({
      _id: z.string(),
      name: z.string(),
      barcode: z.string().optional(),
      status: z.enum(['active', 'inactive']),
    }),
    units: z.array(
      z.object({
        unitName: z.string(),
        sellPrice: z.number(),
        conversionRate: z.number(),
      }),
    ),
  }),
});
export type ProductWithUnits = z.infer<typeof productWithUnitsSchema>['data'];

const bulkAdjustResponseSchema = z.object({
  data: z.object({
    results: z.array(
      z.object({
        productId: z.string(),
        unitName: z.string(),
        quantity: z.number(),
        newStockQuantity: z.number(),
      }),
    ),
  }),
});
export type StockAdjustResult = z.infer<
  typeof bulkAdjustResponseSchema
>['data']['results'][number];

const errorBodySchema = z.object({
  message: z.string().optional(),
  code: z.string().optional(),
  errors: z
    .array(
      z.object({
        field: z.string().optional(),
        message: z.string(),
      }),
    )
    .optional(),
});
export type ProductServiceErrorDetail = NonNullable<
  z.infer<typeof errorBodySchema>['errors']
>[number];

// ---------- Hai loại lỗi — xử lý KHÁC NHAU ở luồng confirm/cancel/return ----------

// (a) product-service ĐÃ phản hồi lỗi (4xx/5xx) → biết chắc thao tác KHÔNG được thực hiện, an toàn để hoàn tác phía mình.
// `code` (VD PRODUCT_INSUFFICIENT_STOCK) có thể thiếu nếu product-service đang chạy bản cũ → luôn có `status` để dự phòng
export class ProductServiceResponseError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string | undefined,
    public readonly details: ProductServiceErrorDetail[] = [],
  ) {
    super(message);
    this.name = 'ProductServiceResponseError';
  }
}

// (b) KHÔNG nhận được phản hồi (timeout, mất kết nối, đọc body lỗi) → KHÔNG biết kho đã đổi hay chưa
export class ProductServiceUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ProductServiceUnavailableError';
  }
}

async function send(
  method: 'GET' | 'POST',
  path: string,
  context: ServiceCallContext,
  body?: unknown,
): Promise<unknown> {
  const target = `${method} ${path}`;

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: context.authorization,
        Accept: 'application/json',
        ...(context.requestId !== undefined
          ? { 'x-request-id': context.requestId }
          : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(env.PRODUCT_SERVICE_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ProductServiceUnavailableError(
      `Không kết nối được product-service (${target})`,
      { cause: error },
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    // Status 2xx mà không đọc được body (VD timeout giữa chừng) → vẫn coi là "không rõ kết quả"
    if (response.ok) {
      throw new ProductServiceUnavailableError(
        `Không đọc được phản hồi từ product-service (${target})`,
        { cause: error },
      );
    }
    payload = undefined;
  }

  if (!response.ok) {
    const parsed = errorBodySchema.safeParse(payload);
    const message =
      (parsed.success ? parsed.data.message : undefined) ??
      `product-service trả HTTP ${response.status}`;
    throw new ProductServiceResponseError(
      response.status,
      message,
      parsed.success ? parsed.data.code : undefined,
      parsed.success ? (parsed.data.errors ?? []) : [],
    );
  }

  return payload;
}

function parseResponse<T>(
  schema: z.ZodType<T>,
  payload: unknown,
  path: string,
): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    logger.error(
      { path, issues: parsed.error.issues },
      'product-service trả dữ liệu không đúng định dạng',
    );
    throw new Error(
      `product-service trả dữ liệu không đúng định dạng (${path})`,
    );
  }
  return parsed.data;
}

// Chỉ dùng cho request ĐỌC: gọi lại 1 lần khi không có phản hồi. Lệnh đổi kho tuyệt đối không retry
async function withSingleRetry<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!(error instanceof ProductServiceUnavailableError)) {
      throw error;
    }
    logger.warn(
      { err: error },
      'product-service không phản hồi, thử lại 1 lần',
    );
    return call();
  }
}

// Trả null khi sản phẩm không tồn tại (404) để service tự quyết định mã lỗi
async function getProductById(
  productId: string,
  context: ServiceCallContext,
): Promise<ProductWithUnits | null> {
  const path = `/products/${encodeURIComponent(productId)}`;
  try {
    const payload = await withSingleRetry(() => send('GET', path, context));
    return parseResponse(productWithUnitsSchema, payload, path).data;
  } catch (error) {
    if (error instanceof ProductServiceResponseError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

// KHÔNG retry: product-service chưa có idempotency key, gọi lại có thể trừ/cộng kho 2 lần
async function bulkAdjustStock(
  type: StockAdjustType,
  items: StockAdjustItem[],
  context: ServiceCallContext,
): Promise<StockAdjustResult[]> {
  const path = '/products/stock/bulk-adjust';
  const payload = await send('POST', path, context, { type, items });

  // Đã nhận 2xx = kho ĐÃ được điều chỉnh. Body sai định dạng không được biến thành lỗi,
  // nếu không phía gọi sẽ hiểu nhầm là thất bại rồi hoàn tác sai
  const parsed = bulkAdjustResponseSchema.safeParse(payload);
  if (!parsed.success) {
    logger.warn(
      { path, issues: parsed.error.issues },
      'bulk-adjust thành công nhưng response không đúng định dạng',
    );
    return [];
  }
  return parsed.data.data.results;
}

export const productServiceClient = {
  getProductById,
  bulkAdjustStock,
};
