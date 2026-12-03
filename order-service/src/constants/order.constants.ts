// ---------- Order ----------
export const ORDER_STATUSES = [
  'draft',
  'confirming',
  'completed',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

// Trạng thái xuất hiện trong lịch sử/danh sách hóa đơn — KHÔNG BAO GIỜ có draft, confirming
export const ORDER_HISTORY_STATUSES = [
  'completed',
  'cancelled',
] as const satisfies readonly OrderStatus[];
export type OrderHistoryStatus = (typeof ORDER_HISTORY_STATUSES)[number];

// Dấu "-" phía trước = giảm dần
export const ORDER_SORTS = [
  '-confirmedAt',
  'confirmedAt',
  '-totalAmount',
  'totalAmount',
] as const;
export type OrderSort = (typeof ORDER_SORTS)[number];

export const RETURN_STATUSES = ['none', 'partial', 'full'] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const SALE_MODES = ['quick', 'normal', 'delivery'] as const;
export type SaleMode = (typeof SALE_MODES)[number];

export const PAYMENT_METHODS = ['cash', 'bank_transfer'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const FUND_TYPES = ['cash', 'bank'] as const;
export type FundType = (typeof FUND_TYPES)[number];

// Quỹ nhận tiền suy ra từ hình thức thanh toán — FE không gửi fundType
export const FUND_TYPE_BY_PAYMENT_METHOD = {
  cash: 'cash',
  bank_transfer: 'bank',
} as const satisfies Record<PaymentMethod, FundType>;

// Giới hạn số dòng của 1 hóa đơn — chặn payload bất thường
export const ORDER_MAX_ITEMS = 200;

// Token cấp trước khi auth-service bổ sung fullName không có tên nhân viên
export const EMPLOYEE_NAME_FALLBACK = 'Không rõ';

// ---------- Return ----------
export const RETURN_REASONS = [
  'defective',
  'changed_mind',
  'wrong_delivery',
  'other',
] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

export const REFUND_METHODS = ['cash', 'debt_deduction'] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];

// ---------- Customer ----------
export const CUSTOMER_GROUPS = ['retail', 'wholesale', 'vip'] as const;
export type CustomerGroup = (typeof CUSTOMER_GROUPS)[number];

export const CUSTOMER_STATUSES = ['active', 'blocked'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

// Dấu "-" phía trước = giảm dần
export const CUSTOMER_SORTS = [
  '-createdAt',
  'createdAt',
  'name',
  '-name',
  'totalSpent',
  '-totalSpent',
  'lastPurchaseAt',
  '-lastPurchaseAt',
] as const;
export type CustomerSort = (typeof CUSTOMER_SORTS)[number];

// ---------- Mã tự sinh (HD0001, TH0001, KH0001) ----------
export const CODE_PREFIXES = {
  order: 'HD',
  return: 'TH',
  customer: 'KH',
} as const;
export type SequenceKey = keyof typeof CODE_PREFIXES;

export const CODE_PAD_LENGTH = 4;

// ---------- Số lượng ----------
// Số lượng cho phép tối đa 3 chữ số thập phân (VD: 1.25 Kg)
export const QUANTITY_DECIMALS = 3;
