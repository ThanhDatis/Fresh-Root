import mongoose, { Types } from 'mongoose';

import {
  productServiceClient,
  ProductServiceResponseError,
  ProductServiceUnavailableError,
  type ProductWithUnits,
  type StockAdjustItem,
} from '../clients/productService.client';
import { logger } from '../config/logger.config';
import {
  EMPLOYEE_NAME_FALLBACK,
  FUND_TYPE_BY_PAYMENT_METHOD,
} from '../constants/order.constants';
import { AppError } from '../errors/AppError';
import type { IOrder, IOrderItem } from '../models/order.model';
import { customerRepository } from '../repositories/customer.repository';
import {
  orderRepository,
  type OrderDocument,
  type OrderSummary,
} from '../repositories/order.repository';
import {
  returnRecordRepository,
  type ReturnRecordDocument,
} from '../repositories/returnRecord.repository';
import type { ApiError, Pagination } from '../types/apiResponse.types';
import {
  allocateOrderDiscount,
  calcGrossAmount,
  calcRefundAmount,
  roundQuantity,
} from '../utils/money';
import type { ServiceCallContext } from '../utils/requestContext';
import { generateCode } from '../utils/sequence';
import type {
  CancelOrderInput,
  ConfirmOrderInput,
  CreateOrderInput,
  ListOrdersQuery,
  NewOrderItemInput,
  ReturnOrderInput,
  UpdateOrderInput,
} from '../validations/order.validation';

type RequestUser = NonNullable<Express.Request['user']>;

// Phần "đóng băng" của 1 dòng: lấy từ product-service khi thêm dòng, sau đó KHÔNG đổi nữa
type ItemSnapshot = Pick<
  IOrderItem,
  | '_id'
  | 'productId'
  | 'productNameSnapshot'
  | 'barcodeSnapshot'
  | 'unitName'
  | 'unitPriceSnapshot'
>;

interface ResolvedCustomer {
  customerId: Types.ObjectId;
  customerNameSnapshot: string;
}

interface OrderTotals {
  items: IOrderItem[];
  subtotal: number;
  totalAmount: number;
}

function validationError(errors: ApiError[]): AppError {
  return new AppError(400, 'Dữ liệu không hợp lệ', 'VALIDATION_FAILED', errors);
}

// Khóa lạc quan: schema bật optimisticConcurrency nên save() lọc theo __v đã đọc và tăng __v.
// Request khác vừa đổi đơn (save khác, hoặc findOneAndUpdateVersioned của confirm/cancel) → VersionError
async function saveWithVersionCheck(order: OrderDocument): Promise<void> {
  try {
    await order.save();
  } catch (error) {
    if (error instanceof mongoose.Error.VersionError) {
      throw new AppError(
        409,
        'Hóa đơn vừa bị thay đổi ở nơi khác, vui lòng tải lại',
        'ORDER_STATE_CONFLICT',
      );
    }
    throw error;
  }
}

// ---------- Lấy dữ liệu sản phẩm ----------

// Gọi song song, mỗi productId chỉ gọi 1 lần (1 sản phẩm có thể xuất hiện ở nhiều dòng khác đơn vị)
async function fetchProducts(
  productIds: string[],
  context: ServiceCallContext,
): Promise<Map<string, ProductWithUnits | null>> {
  const uniqueIds = [...new Set(productIds)];
  try {
    const products = await Promise.all(
      uniqueIds.map((id) => productServiceClient.getProductById(id, context)),
    );
    return new Map(uniqueIds.map((id, index) => [id, products[index] ?? null]));
  } catch (error) {
    if (error instanceof ProductServiceUnavailableError) {
      throw new AppError(
        503,
        'Không kết nối được product-service, vui lòng thử lại',
        'PRODUCT_SERVICE_UNAVAILABLE',
      );
    }
    if (error instanceof ProductServiceResponseError) {
      throw new AppError(
        502,
        'product-service trả lỗi khi lấy thông tin sản phẩm',
        'PRODUCT_SERVICE_ERROR',
      );
    }
    throw error;
  }
}

// Snapshot cho dòng mới — giá luôn lấy từ product-service, KHÔNG BAO GIỜ tin giá FE gửi lên
function createSnapshot(
  item: Pick<NewOrderItemInput, 'productId' | 'unitName'>,
  product: ProductWithUnits | null,
  index: number,
): ItemSnapshot {
  if (!product) {
    throw new AppError(
      422,
      'Không tìm thấy sản phẩm',
      'ORDER_PRODUCT_NOT_FOUND',
      [
        {
          field: `items.${index}.productId`,
          message: 'Sản phẩm không tồn tại',
        },
      ],
    );
  }
  if (product.product.status !== 'active') {
    throw new AppError(
      422,
      `Sản phẩm "${product.product.name}" đã ngừng bán`,
      'ORDER_PRODUCT_INACTIVE',
      [{ field: `items.${index}.productId`, message: 'Sản phẩm đã ngừng bán' }],
    );
  }

  const unit = product.units.find((u) => u.unitName === item.unitName);
  if (!unit) {
    throw new AppError(
      422,
      `Sản phẩm "${product.product.name}" không có đơn vị "${item.unitName}"`,
      'ORDER_PRODUCT_NOT_FOUND',
      [
        {
          field: `items.${index}.unitName`,
          message: 'Đơn vị tính không tồn tại',
        },
      ],
    );
  }

  return {
    _id: new Types.ObjectId(),
    productId: item.productId,
    productNameSnapshot: product.product.name,
    ...(product.product.barcode !== undefined
      ? { barcodeSnapshot: product.product.barcode }
      : {}),
    unitName: unit.unitName,
    unitPriceSnapshot: unit.sellPrice,
  };
}

// ---------- Tính tiền ----------

function buildLine(
  snapshot: ItemSnapshot,
  quantity: number,
  lineDiscount: number,
  index: number,
): IOrderItem {
  const grossAmount = calcGrossAmount(snapshot.unitPriceSnapshot, quantity);
  if (lineDiscount > grossAmount) {
    throw validationError([
      {
        field: `items.${index}.lineDiscount`,
        message: `Giảm giá dòng không được vượt thành tiền (${grossAmount})`,
      },
    ]);
  }

  const lineTotal = grossAmount - lineDiscount;
  return {
    _id: snapshot._id,
    productId: snapshot.productId,
    productNameSnapshot: snapshot.productNameSnapshot,
    ...(snapshot.barcodeSnapshot !== undefined
      ? { barcodeSnapshot: snapshot.barcodeSnapshot }
      : {}),
    unitName: snapshot.unitName,
    unitPriceSnapshot: snapshot.unitPriceSnapshot,
    quantity,
    lineDiscount,
    lineTotal,
    allocatedOrderDiscount: 0,
    finalLineTotal: lineTotal,
    returnedQuantity: 0,
    refundedAmount: 0,
  };
}

// Tính lại tổng và phân bổ orderDiscount vào từng dòng mỗi lần lưu nháp,
// để FE luôn thấy số tiền thực trả từng dòng; confirm sẽ tính lại một lần nữa trước khi chốt
function applyTotals(items: IOrderItem[], orderDiscount: number): OrderTotals {
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  if (orderDiscount > subtotal) {
    throw validationError([
      {
        field: 'orderDiscount',
        message: `Giảm giá hóa đơn không được vượt tổng tiền hàng (${subtotal})`,
      },
    ]);
  }

  const allocations = allocateOrderDiscount(
    items.map((item) => item.lineTotal),
    orderDiscount,
  );
  const allocatedItems = items.map((item, index) => {
    const allocatedOrderDiscount = allocations[index] ?? 0;
    return {
      ...item,
      allocatedOrderDiscount,
      finalLineTotal: item.lineTotal - allocatedOrderDiscount,
    };
  });

  return {
    items: allocatedItems,
    subtotal,
    totalAmount: subtotal - orderDiscount,
  };
}

// ---------- Khách hàng ----------

async function resolveCustomer(customerId: string): Promise<ResolvedCustomer> {
  const customer = await customerRepository.findById(customerId);
  if (!customer) {
    throw new AppError(404, 'Không tìm thấy khách hàng', 'CUSTOMER_NOT_FOUND');
  }
  if (customer.status === 'blocked') {
    throw new AppError(
      422,
      'Khách hàng đang bị khóa, không thể chọn cho hóa đơn mới',
      'CUSTOMER_BLOCKED',
    );
  }
  return { customerId: customer._id, customerNameSnapshot: customer.name };
}

// ---------- Nghiệp vụ ----------

async function createDraft(
  input: CreateOrderInput,
  user: RequestUser,
  context: ServiceCallContext,
): Promise<OrderDocument> {
  const customer =
    input.customerId !== undefined && input.customerId !== null
      ? await resolveCustomer(input.customerId)
      : null;

  const products = await fetchProducts(
    input.items.map((item) => item.productId),
    context,
  );
  const lines = input.items.map((item, index) =>
    buildLine(
      createSnapshot(item, products.get(item.productId) ?? null, index),
      item.quantity,
      item.lineDiscount,
      index,
    ),
  );
  const totals = applyTotals(lines, input.orderDiscount);

  return orderRepository.create({
    status: 'draft',
    returnStatus: 'none',
    saleMode: input.saleMode,
    employeeId: user.userId,
    employeeNameSnapshot: user.fullName ?? EMPLOYEE_NAME_FALLBACK,
    customerId: customer?.customerId ?? null,
    ...(customer
      ? { customerNameSnapshot: customer.customerNameSnapshot }
      : {}),
    ...(input.note !== undefined ? { note: input.note } : {}),
    items: totals.items,
    subtotal: totals.subtotal,
    orderDiscount: input.orderDiscount,
    totalAmount: totals.totalAmount,
  });
}

async function listMyDrafts(userId: string): Promise<OrderDocument[]> {
  return orderRepository.findDraftsByEmployeeId(userId);
}

async function resolveDraftItems(
  order: OrderDocument,
  inputItems: NonNullable<UpdateOrderInput['items']>,
  context: ServiceCallContext,
): Promise<IOrderItem[]> {
  const existingById = new Map(
    order.items.map((item) => [item._id.toString(), item]),
  );

  // Chỉ gọi product-service cho dòng MỚI — dòng cũ giữ nguyên snapshot giá
  const products = await fetchProducts(
    inputItems
      .filter((item) => item._id === undefined)
      .map((item) => item.productId),
    context,
  );

  return inputItems.map((item, index) => {
    if (item._id === undefined) {
      return buildLine(
        createSnapshot(item, products.get(item.productId) ?? null, index),
        item.quantity,
        item.lineDiscount ?? 0,
        index,
      );
    }

    const existing = existingById.get(item._id);
    if (!existing) {
      throw validationError([
        {
          field: `items.${index}._id`,
          message: 'Dòng không thuộc hóa đơn này',
        },
      ]);
    }
    if (
      existing.productId !== item.productId ||
      existing.unitName !== item.unitName
    ) {
      throw validationError([
        {
          field: `items.${index}`,
          message:
            'Không được đổi sản phẩm/đơn vị của dòng đã có — hãy xóa dòng đó và thêm dòng mới',
        },
      ]);
    }
    return buildLine(
      existing,
      item.quantity,
      item.lineDiscount ?? existing.lineDiscount,
      index,
    );
  });
}

async function updateDraft(
  order: OrderDocument,
  input: UpdateOrderInput,
  context: ServiceCallContext,
): Promise<OrderDocument> {
  const items =
    input.items !== undefined
      ? await resolveDraftItems(order, input.items, context)
      : order.items.map((item, index) =>
          buildLine(item, item.quantity, item.lineDiscount, index),
        );

  const orderDiscount = input.orderDiscount ?? order.orderDiscount;
  const totals = applyTotals(items, orderDiscount);

  if (input.customerId === null) {
    order.set({ customerId: null, customerNameSnapshot: undefined });
  } else if (input.customerId !== undefined) {
    const customer = await resolveCustomer(input.customerId);
    order.set(customer);
  }
  if (input.saleMode !== undefined) {
    order.saleMode = input.saleMode;
  }
  if (input.note !== undefined) {
    order.note = input.note;
  }
  order.set({
    items: totals.items,
    subtotal: totals.subtotal,
    orderDiscount,
    totalAmount: totals.totalAmount,
  });

  await saveWithVersionCheck(order);
  return order;
}

async function deleteDraft(order: OrderDocument): Promise<void> {
  const deleted = await orderRepository.deleteDraftById(order._id);
  if (!deleted) {
    throw new AppError(
      422,
      'Chỉ xóa được hóa đơn đang ở trạng thái nháp',
      'ORDER_NOT_EDITABLE',
    );
  }
}

// ---------- Xác nhận thanh toán (order-service.md mục 4.3) ----------

type PaymentFields = Pick<
  IOrder,
  'paymentMethod' | 'fundType' | 'amountReceived' | 'changeAmount'
>;

function toStockItems(items: readonly IOrderItem[]): StockAdjustItem[] {
  return items.map(({ productId, unitName, quantity }) => ({
    productId,
    unitName,
    quantity,
  }));
}

function buildPayment(
  input: ConfirmOrderInput,
  totalAmount: number,
): PaymentFields {
  const fundType = FUND_TYPE_BY_PAYMENT_METHOD[input.paymentMethod];
  if (input.paymentMethod !== 'cash') {
    return { paymentMethod: input.paymentMethod, fundType };
  }

  // superRefine của confirmOrderSchema đã bắt buộc amountReceived khi trả tiền mặt
  const amountReceived = input.amountReceived ?? 0;
  if (amountReceived < totalAmount) {
    throw new AppError(
      422,
      `Tiền khách đưa (${amountReceived}) nhỏ hơn tổng tiền (${totalAmount})`,
      'ORDER_PAYMENT_INSUFFICIENT',
    );
  }
  return {
    paymentMethod: input.paymentMethod,
    fundType,
    amountReceived,
    changeAmount: amountReceived - totalAmount,
  };
}

function confirmInProgressError(): AppError {
  return new AppError(
    409,
    'Hóa đơn đang được xác nhận thanh toán, vui lòng đợi',
    'ORDER_CONFIRM_IN_PROGRESS',
  );
}

function notDraftError(): AppError {
  return new AppError(
    422,
    'Chỉ xác nhận thanh toán được hóa đơn đang ở trạng thái nháp',
    'ORDER_NOT_DRAFT',
  );
}

// Chiếm quyền draft → confirming bằng 1 update nguyên tử: bấm đúp / 2 tab gọi cùng lúc thì chỉ 1 request thắng.
// Điều kiện có cả __v: nếu nháp vừa bị sửa sau khi mình đọc, không xác nhận một bản đã cũ
async function claimForConfirm(order: OrderDocument): Promise<OrderDocument> {
  const claimed = await orderRepository.findOneAndUpdateVersioned(
    { _id: order._id, status: 'draft', __v: order.__v },
    { $set: { status: 'confirming' } },
  );
  if (claimed) {
    return claimed;
  }

  const current = await orderRepository.findById(order._id);
  if (!current) {
    throw new AppError(404, 'Không tìm thấy hóa đơn', 'ORDER_NOT_FOUND');
  }
  if (current.status === 'confirming') {
    throw confirmInProgressError();
  }
  if (current.status === 'draft') {
    throw new AppError(
      409,
      'Hóa đơn vừa được sửa ở nơi khác, vui lòng tải lại rồi thanh toán',
      'ORDER_STATE_CONFLICT',
    );
  }
  throw notDraftError();
}

// Trả quyền lại cho nháp khi biết chắc kho KHÔNG bị trừ (hoặc đã hoàn kho xong)
async function revertToDraft(orderId: Types.ObjectId): Promise<void> {
  try {
    await orderRepository.findOneAndUpdateVersioned(
      { _id: orderId, status: 'confirming' },
      { $set: { status: 'draft' } },
    );
  } catch (error) {
    logger.error(
      { err: error, orderId: orderId.toString() },
      'Không trả được hóa đơn về nháp — đơn kẹt ở confirming, cần Admin xử lý',
    );
  }
}

// Hoàn lại kho vừa trừ khi bước sau lỗi. false = hoàn kho cũng lỗi → đơn phải giữ confirming để Admin đối soát
async function compensateStockDeduction(
  orderId: Types.ObjectId,
  items: readonly IOrderItem[],
  context: ServiceCallContext,
): Promise<boolean> {
  try {
    await productServiceClient.bulkAdjustStock(
      'sale_return',
      toStockItems(items),
      context,
    );
    return true;
  } catch (error) {
    logger.error(
      { err: error, orderId: orderId.toString() },
      'Hoàn kho sau khi xác nhận lỗi THẤT BẠI — cần Admin đối soát tồn kho',
    );
    return false;
  }
}

// product-service đã phản hồi lỗi → kho chắc chắn không đổi (product-service tự hoàn tác trong lô).
// Ưu tiên `code`; thiếu `code` (product-service bản cũ) thì dự phòng theo HTTP status
function stockDeductionError(
  error: ProductServiceResponseError,
  items: readonly IOrderItem[],
): AppError {
  const isInsufficient =
    error.code === 'PRODUCT_INSUFFICIENT_STOCK' ||
    (error.code === undefined && error.status === 422);
  if (isInsufficient) {
    // product-service dừng ở sản phẩm thiếu ĐẦU TIÊN nên danh sách thường chỉ có 1 sản phẩm
    const shortProductIds = new Set(
      error.details
        .map((detail) => detail.field)
        .filter((field): field is string => field !== undefined),
    );
    const errors: ApiError[] = items.flatMap((item, index) =>
      shortProductIds.has(item.productId)
        ? [
            {
              field: `items.${index}`,
              message: `"${item.productNameSnapshot}" không đủ tồn kho`,
            },
          ]
        : [],
    );
    return new AppError(
      422,
      'Không đủ tồn kho để thanh toán',
      'ORDER_INSUFFICIENT_STOCK',
      errors,
    );
  }

  const isNotFound =
    error.code === 'PRODUCT_NOT_FOUND' ||
    error.code === 'PRODUCT_UNIT_NOT_FOUND' ||
    (error.code === undefined && error.status === 404);
  if (isNotFound) {
    return new AppError(
      422,
      'Có sản phẩm hoặc đơn vị tính không còn tồn tại, vui lòng kiểm tra lại giỏ hàng',
      'ORDER_PRODUCT_NOT_FOUND',
    );
  }

  return new AppError(
    502,
    'product-service trả lỗi khi trừ kho',
    'PRODUCT_SERVICE_ERROR',
  );
}

async function recordCustomerPurchase(order: OrderDocument): Promise<void> {
  if (!order.customerId || order.confirmedAt === undefined) {
    return;
  }
  try {
    await customerRepository.recordPurchase(
      order.customerId,
      order.totalAmount,
      order.confirmedAt,
    );
  } catch (error) {
    // Best-effort (order-service.md mục 2.2): lệch số liệu khách hàng không được làm hỏng hóa đơn đã thanh toán
    logger.warn(
      { err: error, orderId: order._id.toString() },
      'Không cập nhật được số liệu tổng hợp của khách hàng',
    );
  }
}

async function confirmOrder(
  order: OrderDocument,
  input: ConfirmOrderInput,
  context: ServiceCallContext,
): Promise<OrderDocument> {
  // 1. Validate trước mọi side effect
  if (order.status === 'confirming') {
    throw confirmInProgressError();
  }
  if (order.status !== 'draft') {
    throw notDraftError();
  }
  if (order.items.length === 0) {
    throw new AppError(422, 'Hóa đơn chưa có sản phẩm nào', 'ORDER_EMPTY');
  }
  const totals = applyTotals(
    order.items.map((item, index) =>
      buildLine(item, item.quantity, item.lineDiscount, index),
    ),
    order.orderDiscount,
  );
  const payment = buildPayment(input, totals.totalAmount);

  // 2. Chiếm quyền draft → confirming
  const claimed = await claimForConfirm(order);

  // 3. Trừ kho — KHÔNG retry
  try {
    await productServiceClient.bulkAdjustStock(
      'sale',
      toStockItems(totals.items),
      context,
    );
  } catch (error) {
    if (error instanceof ProductServiceResponseError) {
      await revertToDraft(claimed._id);
      throw stockDeductionError(error, totals.items);
    }
    // Không có phản hồi (hoặc lỗi không lường trước) → KHÔNG biết kho đã bị trừ chưa: giữ confirming, không tự hoàn tác
    logger.error(
      { err: error, orderId: claimed._id.toString() },
      'Không rõ kết quả trừ kho — hóa đơn giữ ở confirming, cần Admin kiểm tra tồn kho',
    );
    throw new AppError(
      503,
      'Không xác nhận được kết quả trừ kho. Hóa đơn đang chờ kiểm tra — vui lòng báo Admin, KHÔNG thanh toán lại',
      'PRODUCT_SERVICE_UNAVAILABLE',
    );
  }

  // 4. [TODO — cashbook-service] Ghi Thu totalAmount vào quỹ payment.fundType, nguồn "Bán hàng (POS)" (order-service.md 4.3 bước 5).
  //    Khi tích hợp: ghi sổ quỹ lỗi → compensateStockDeduction() rồi revertToDraft(), giống nhánh lỗi ở bước 5

  // 5. Chốt hóa đơn: cấp mã + completed
  let completed: OrderDocument | null = null;
  try {
    const orderCode = await generateCode('order');
    completed = await orderRepository.findOneAndUpdateVersioned(
      { _id: claimed._id, status: 'confirming' },
      {
        $set: {
          status: 'completed',
          orderCode,
          confirmedAt: new Date(),
          items: totals.items,
          subtotal: totals.subtotal,
          totalAmount: totals.totalAmount,
          ...payment,
        },
      },
    );
  } catch (error) {
    logger.error(
      { err: error, orderId: claimed._id.toString() },
      'Không chốt được hóa đơn sau khi đã trừ kho',
    );
    // Lệnh ghi có thể đã thành công dù driver báo lỗi (VD mất kết nối lúc chờ phản hồi) → đọc lại trước khi hoàn kho
    const current = await orderRepository
      .findById(claimed._id)
      .catch(() => null);
    if (current?.status === 'completed') {
      completed = current;
    }
  }

  if (!completed) {
    const compensated = await compensateStockDeduction(
      claimed._id,
      totals.items,
      context,
    );
    if (compensated) {
      await revertToDraft(claimed._id);
    }
    throw new AppError(
      500,
      compensated
        ? 'Không lưu được hóa đơn, đã hoàn lại tồn kho — vui lòng thử lại'
        : 'Không lưu được hóa đơn và hoàn kho thất bại — vui lòng báo Admin, KHÔNG thanh toán lại',
      'ORDER_CONFIRM_FAILED',
    );
  }

  // 6. Số liệu khách hàng (best-effort)
  await recordCustomerPurchase(completed);

  return completed;
}

// ---------- Đọc dữ liệu (order-service.md mục 4.6) ----------

export interface ReturnSummary {
  _id: Types.ObjectId;
  returnCode: string;
  totalRefundAmount: number;
  refundMethod: ReturnRecordDocument['refundMethod'];
  reason: ReturnRecordDocument['reason'];
  createdAt: Date;
}

export interface OrderDetail {
  order: OrderDocument;
  returns: ReturnSummary[];
}

async function listOrders(
  query: ListOrdersQuery,
  user: RequestUser,
): Promise<{ items: OrderSummary[]; pagination: Pagination }> {
  const {
    page,
    limit,
    sort,
    from,
    to,
    status,
    returnStatus,
    paymentMethod,
    customerId,
    search,
  } = query;

  // Thu ngân: ÉP chỉ thấy hóa đơn của mình, bỏ qua mọi employeeId trên query. Admin: lọc tùy chọn
  const employeeId = user.role === 'cashier' ? user.userId : query.employeeId;

  const { items, totalItems } = await orderRepository.list({
    page,
    limit,
    sort,
    ...(employeeId !== undefined ? { employeeId } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(returnStatus !== undefined ? { returnStatus } : {}),
    ...(paymentMethod !== undefined ? { paymentMethod } : {}),
    ...(customerId !== undefined ? { customerId } : {}),
    ...(search !== undefined ? { search } : {}),
  });

  return {
    items,
    pagination: {
      page,
      limit,
      totalItems,
      totalPages: Math.ceil(totalItems / limit),
    },
  };
}

// order đã qua requireOrderAccess → quyền xem đã được kiểm tra
async function getOrderDetail(order: OrderDocument): Promise<OrderDetail> {
  const returns = await returnRecordRepository.findByOrderId(order._id);
  return {
    order,
    returns: returns.map((record) => ({
      _id: record._id,
      returnCode: record.returnCode,
      totalRefundAmount: record.totalRefundAmount,
      refundMethod: record.refundMethod,
      reason: record.reason,
      createdAt: record.createdAt,
    })),
  };
}

async function listOrderReturns(
  order: OrderDocument,
): Promise<ReturnRecordDocument[]> {
  return returnRecordRepository.findByOrderId(order._id);
}

// ---------- Hoàn kho (dùng chung cho Hủy và Trả hàng) ----------

// - restored:    product-service xác nhận đã cộng kho
// - not_applied: chắc chắn CHƯA cộng gì → an toàn để hoàn tác phía order-service
// - uncertain:   có thể đã cộng một phần hoặc toàn bộ → KHÔNG hoàn tác, để Admin đối soát
export type RestockOutcome = 'restored' | 'not_applied' | 'uncertain';

// product-service chạy verifyToken + validate TRƯỚC khi đụng vào kho, nên 400/401/403 = chưa cộng gì.
// Lỗi khác thì không chắc: `sale_return` KHÔNG tự hoàn tác khi lỗi giữa lô (VD 404 đơn vị bị xóa ở dòng thứ 3
// thì 2 dòng đầu đã được cộng), và không có phản hồi thì không biết gì
const STATUSES_BEFORE_STOCK_CHANGE = new Set([400, 401, 403]);

async function restockItems(
  orderId: Types.ObjectId,
  items: StockAdjustItem[],
  context: ServiceCallContext,
): Promise<RestockOutcome> {
  try {
    await productServiceClient.bulkAdjustStock('sale_return', items, context);
    return 'restored';
  } catch (error) {
    if (
      error instanceof ProductServiceResponseError &&
      STATUSES_BEFORE_STOCK_CHANGE.has(error.status)
    ) {
      return 'not_applied';
    }
    logger.error(
      { err: error, orderId: orderId.toString(), items },
      'Hoàn kho không rõ kết quả (có thể đã cộng một phần) — cần Admin đối soát tồn kho',
    );
    return 'uncertain';
  }
}

// ---------- Hủy hóa đơn (order-service.md mục 4.4) — chỉ Admin ----------

export interface CancelOrderResult {
  order: OrderDocument;
  // false = hóa đơn ĐÃ hủy nhưng chưa chắc kho được cộng lại đủ → FE hiện cảnh báo, Admin kiểm tra tồn kho
  stockRestored: boolean;
}

function assertCancellable(
  order: Pick<IOrder, 'status' | 'returnStatus'>,
): void {
  if (order.status === 'cancelled') {
    throw new AppError(
      422,
      'Hóa đơn đã bị hủy trước đó',
      'ORDER_ALREADY_CANCELLED',
    );
  }
  if (order.status !== 'completed') {
    throw new AppError(
      422,
      'Chỉ hủy được hóa đơn đã thanh toán',
      'ORDER_INVALID_STATUS_FOR_CANCEL',
    );
  }
  if (order.returnStatus !== 'none') {
    throw new AppError(
      422,
      'Hóa đơn đã có phiếu trả hàng, không thể hủy — hãy xử lý qua luồng Trả hàng',
      'ORDER_HAS_RETURNS',
    );
  }
}

async function revertCancellation(orderId: Types.ObjectId): Promise<void> {
  try {
    await orderRepository.findOneAndUpdateVersioned(
      { _id: orderId, status: 'cancelled' },
      {
        $set: { status: 'completed' },
        $unset: { cancelReason: '', cancelledBy: '', cancelledAt: '' },
      },
    );
  } catch (error) {
    logger.error(
      { err: error, orderId: orderId.toString() },
      'Không đưa được hóa đơn về completed sau khi hủy thất bại — cần Admin xử lý',
    );
  }
}

async function revertCustomerPurchase(order: OrderDocument): Promise<void> {
  if (!order.customerId) {
    return;
  }
  try {
    await customerRepository.revertPurchase(
      order.customerId,
      order.totalAmount,
    );
  } catch (error) {
    logger.warn(
      { err: error, orderId: order._id.toString() },
      'Không cập nhật được số liệu tổng hợp của khách hàng sau khi hủy',
    );
  }
}

async function cancelOrder(
  order: OrderDocument,
  input: CancelOrderInput,
  user: RequestUser,
  context: ServiceCallContext,
): Promise<CancelOrderResult> {
  // 1. Validate trước (lý do đã qua zod, quyền Admin đã qua requireRole)
  assertCancellable(order);

  // 2. Chiếm quyền completed → cancelled bằng 1 update nguyên tử (bấm đúp → chỉ 1 request hoàn kho).
  //    findOneAndUpdateVersioned tăng __v → luồng Trả hàng đang chạy song song sẽ bị VersionError
  const cancelled = await orderRepository.findOneAndUpdateVersioned(
    { _id: order._id, status: 'completed', returnStatus: 'none' },
    {
      $set: {
        status: 'cancelled',
        cancelReason: input.cancelReason,
        cancelledBy: user.userId,
        cancelledAt: new Date(),
      },
    },
  );
  if (!cancelled) {
    const current = await orderRepository.findById(order._id);
    if (!current) {
      throw new AppError(404, 'Không tìm thấy hóa đơn', 'ORDER_NOT_FOUND');
    }
    assertCancellable(current);
    // Vẫn completed + none mà không khớp → vừa bị đổi rồi đổi lại, để FE tải lại cho chắc
    throw new AppError(
      409,
      'Hóa đơn vừa bị thay đổi ở nơi khác, vui lòng tải lại',
      'ORDER_STATE_CONFLICT',
    );
  }

  // 3. Hoàn kho
  const restock = await restockItems(
    cancelled._id,
    toStockItems(cancelled.items),
    context,
  );
  if (restock === 'not_applied') {
    await revertCancellation(cancelled._id);
    throw new AppError(
      502,
      'Không hoàn được tồn kho nên chưa hủy hóa đơn, vui lòng thử lại',
      'PRODUCT_SERVICE_ERROR',
    );
  }

  // 4. [TODO — cashbook-service] Ghi Chi totalAmount vào quỹ cancelled.fundType (order-service.md 4.4 bước 4).
  //    Khi tích hợp: ghi sổ quỹ lỗi → trừ kho lại ('sale') nếu restock === 'restored', rồi revertCancellation()

  // 5. Số liệu khách hàng (best-effort)
  await revertCustomerPurchase(cancelled);

  return { order: cancelled, stockRestored: restock === 'restored' };
}

// ---------- Trả hàng (order-service.md mục 4.5) ----------

export interface ReturnOrderResult {
  returnRecord: ReturnRecordDocument;
  order: OrderDocument;
  // false = đã ghi nhận trả hàng nhưng chưa chắc kho được cộng lại đủ → FE cảnh báo, Admin đối soát
  stockRestored: boolean;
}

interface ReturnLine {
  item: IOrderItem; // dòng gốc của hóa đơn
  quantity: number;
  refundAmount: number;
}

function computeReturnStatus(
  items: readonly IOrderItem[],
): IOrder['returnStatus'] {
  if (items.every((item) => item.returnedQuantity === item.quantity)) {
    return 'full';
  }
  return items.some((item) => item.returnedQuantity > 0) ? 'partial' : 'none';
}

// Kiểm tra số lượng còn trả được và tính tiền hoàn — PHẢI chạy trước khi cộng dồn vào dòng
function buildReturnLines(
  order: OrderDocument,
  input: ReturnOrderInput,
): ReturnLine[] {
  const itemById = new Map(
    order.items.map((item) => [item._id.toString(), item]),
  );

  return input.items.map((entry, index) => {
    const item = itemById.get(entry.orderItemId);
    if (!item) {
      throw validationError([
        {
          field: `items.${index}.orderItemId`,
          message: 'Dòng không thuộc hóa đơn này',
        },
      ]);
    }

    const remaining = roundQuantity(item.quantity - item.returnedQuantity);
    if (entry.quantity > remaining) {
      throw new AppError(
        422,
        `"${item.productNameSnapshot}" chỉ còn ${remaining} ${item.unitName} có thể trả`,
        'RETURN_QUANTITY_EXCEEDS',
        [{ field: `items.${index}.quantity`, message: `Tối đa ${remaining}` }],
      );
    }

    return {
      item,
      quantity: entry.quantity,
      refundAmount: calcRefundAmount(item, entry.quantity),
    };
  });
}

// direction 1 = ghi nhận lần trả, -1 = gỡ lần trả. roundQuantity sau mỗi phép cộng để tránh 0.30000000000000004
function applyReturnLines(
  order: OrderDocument,
  lines: readonly ReturnLine[],
  direction: 1 | -1,
): void {
  for (const line of lines) {
    const item = order.items.find((candidate) =>
      candidate._id.equals(line.item._id),
    );
    if (!item) {
      continue;
    }
    item.returnedQuantity = roundQuantity(
      item.returnedQuantity + direction * line.quantity,
    );
    item.refundedAmount += direction * line.refundAmount;
  }
  order.returnStatus = computeReturnStatus(order.items);
}

// Đọc lại bản mới nhất rồi gỡ đúng lần trả này — không dùng lại document cũ đã save
async function revertReturnLines(
  orderId: Types.ObjectId,
  lines: readonly ReturnLine[],
): Promise<void> {
  try {
    const fresh = await orderRepository.findById(orderId);
    if (!fresh) {
      return;
    }
    applyReturnLines(fresh, lines, -1);
    await fresh.save();
  } catch (error) {
    logger.error(
      { err: error, orderId: orderId.toString() },
      'Không gỡ được số lượng trả hàng sau khi hoàn kho thất bại — cần Admin xử lý',
    );
  }
}

async function recordCustomerRefund(
  order: OrderDocument,
  amount: number,
): Promise<void> {
  if (!order.customerId || amount === 0) {
    return;
  }
  try {
    await customerRepository.recordRefund(order.customerId, amount);
  } catch (error) {
    logger.warn(
      { err: error, orderId: order._id.toString() },
      'Không cập nhật được số liệu tổng hợp của khách hàng sau khi trả hàng',
    );
  }
}

async function returnOrder(
  order: OrderDocument,
  input: ReturnOrderInput,
  user: RequestUser,
  context: ServiceCallContext,
): Promise<ReturnOrderResult> {
  // 1. Idempotent theo requestId: bấm đúp / retry mạng sau khi đã thành công → trả lại đúng phiếu cũ
  const existing = await returnRecordRepository.findByRequestId(
    input.requestId,
  );
  if (existing) {
    if (!existing.orderId.equals(order._id)) {
      throw new AppError(
        409,
        'requestId đã được dùng cho một hóa đơn khác',
        'RETURN_REQUEST_ID_CONFLICT',
      );
    }
    return {
      returnRecord: existing,
      order,
      stockRestored: existing.stockRestored,
    };
  }

  if (order.status !== 'completed' || order.returnStatus === 'full') {
    throw new AppError(
      422,
      'Chỉ trả hàng được cho hóa đơn đã thanh toán và chưa trả hết',
      'ORDER_INVALID_STATUS_FOR_RETURN',
    );
  }

  // 2–3. Kiểm tra số lượng còn trả được + tính tiền hoàn lũy kế
  const lines = buildReturnLines(order, input);

  // 4. Ghi nhận trên hóa đơn bằng khóa lạc quan: 2 lần trả song song (khác requestId) → lần sau nhận 409,
  //    tải lại thì sẽ thấy số lượng còn lại đúng thực tế. Hủy hóa đơn song song cũng làm lần này nhận 409
  applyReturnLines(order, lines, 1);
  await saveWithVersionCheck(order);

  // 5. Hoàn kho
  const restock = await restockItems(
    order._id,
    lines.map((line) => ({
      productId: line.item.productId,
      unitName: line.item.unitName,
      quantity: line.quantity,
    })),
    context,
  );
  if (restock === 'not_applied') {
    await revertReturnLines(order._id, lines);
    throw new AppError(
      502,
      'Không hoàn được tồn kho nên chưa ghi nhận trả hàng, vui lòng thử lại',
      'PRODUCT_SERVICE_ERROR',
    );
  }

  const totalRefundAmount = lines.reduce(
    (sum, line) => sum + line.refundAmount,
    0,
  );
  const refundFundType =
    input.refundMethod === 'cash'
      ? (input.refundFundType ?? order.fundType ?? 'cash')
      : undefined;

  // 6. [TODO — cashbook-service] refundMethod = 'cash' → ghi Chi totalRefundAmount vào quỹ refundFundType
  //    (order-service.md 4.5 bước 6); 'debt_deduction' → không ghi sổ quỹ.
  //    Khi tích hợp: ghi sổ quỹ lỗi → trừ kho lại ('sale') nếu restock === 'restored', rồi revertReturnLines()

  // 7. Tạo phiếu trả hàng
  let returnRecord: ReturnRecordDocument;
  try {
    returnRecord = await returnRecordRepository.create({
      returnCode: await generateCode('return'),
      requestId: input.requestId,
      orderId: order._id,
      orderCodeSnapshot: order.orderCode ?? '',
      items: lines.map((line) => ({
        orderItemId: line.item._id,
        productId: line.item.productId,
        productNameSnapshot: line.item.productNameSnapshot,
        unitName: line.item.unitName,
        unitPriceSnapshot: line.item.unitPriceSnapshot,
        quantity: line.quantity,
        refundAmount: line.refundAmount,
      })),
      totalRefundAmount,
      reason: input.reason,
      ...(input.reasonNote !== undefined
        ? { reasonNote: input.reasonNote }
        : {}),
      refundMethod: input.refundMethod,
      ...(refundFundType !== undefined ? { refundFundType } : {}),
      employeeId: user.userId,
      employeeNameSnapshot: user.fullName ?? EMPLOYEE_NAME_FALLBACK,
      stockRestored: restock === 'restored',
    });
  } catch (error) {
    // Hóa đơn đã ghi nhận + kho đã cộng nhưng không có phiếu → log đủ dữ liệu để Admin lập lại phiếu
    logger.error(
      {
        err: error,
        orderId: order._id.toString(),
        requestId: input.requestId,
        items: input.items,
        totalRefundAmount,
      },
      'Đã ghi nhận trả hàng nhưng KHÔNG tạo được phiếu trả hàng — cần Admin lập lại phiếu',
    );
    throw error;
  }

  // 8. Số liệu khách hàng (best-effort)
  await recordCustomerRefund(order, totalRefundAmount);

  return { returnRecord, order, stockRestored: restock === 'restored' };
}

export const orderService = {
  createDraft,
  listMyDrafts,
  updateDraft,
  deleteDraft,
  confirmOrder,
  cancelOrder,
  returnOrder,
  listOrders,
  getOrderDetail,
  listOrderReturns,
};
