import type {
  HydratedDocument,
  QueryFilter,
  Types,
  UpdateQuery,
} from 'mongoose';

import {
  ORDER_HISTORY_STATUSES,
  type OrderHistoryStatus,
  type OrderSort,
  type PaymentMethod,
  type ReturnStatus,
} from '../constants/order.constants';
import { OrderModel, type IOrder } from '../models/order.model';
import { escapeRegex } from '../utils/regex';

export type OrderDocument = HydratedDocument<IOrder>;

// Bản tóm tắt cho danh sách — bỏ items cho nhẹ; xem chi tiết từng dòng qua GET /orders/:id
export type OrderSummary = Omit<IOrder, 'items'>;

export interface OrderListFilter {
  employeeId?: string;
  customerId?: string;
  status?: OrderHistoryStatus;
  returnStatus?: ReturnStatus;
  paymentMethod?: PaymentMethod;
  from?: Date;
  to?: Date;
  search?: string;
}

interface ListOrdersParams extends OrderListFilter {
  page: number;
  limit: number;
  sort: OrderSort;
}

interface ListOrdersResult {
  items: OrderSummary[];
  totalItems: number;
}

async function create(data: Partial<IOrder>): Promise<OrderDocument> {
  return OrderModel.create(data);
}

async function findById(
  id: string | Types.ObjectId,
): Promise<OrderDocument | null> {
  return OrderModel.findById(id);
}

// Nháp của 1 nhân viên, cũ trước mới sau — đúng thứ tự các tab hóa đơn tại POS
async function findDraftsByEmployeeId(
  employeeId: string,
): Promise<OrderDocument[]> {
  return OrderModel.find({ employeeId, status: 'draft' }).sort({
    createdAt: 1,
  });
}

// Xóa có điều kiện status: 'draft' — nếu đơn vừa bị chuyển sang confirming bởi request khác thì không xóa
async function deleteDraftById(id: string | Types.ObjectId): Promise<boolean> {
  const result = await OrderModel.deleteOne({ _id: id, status: 'draft' });
  return result.deletedCount > 0;
}

async function existsByCustomerId(
  customerId: string | Types.ObjectId,
): Promise<boolean> {
  const found = await OrderModel.exists({ customerId });
  return found !== null;
}

// Update nguyên tử có điều kiện (chiếm quyền confirm/cancel...). LUÔN tăng __v: update kiểu này không đi qua save(),
// nếu không tăng __v thì save() của luồng Trả hàng (optimisticConcurrency) sẽ không phát hiện được thay đổi.
// Truyền field cần đổi trong $set, không đặt trực tiếp ở cấp ngoài cùng.
async function findOneAndUpdateVersioned(
  filter: QueryFilter<IOrder>,
  update: UpdateQuery<IOrder>,
): Promise<OrderDocument | null> {
  return OrderModel.findOneAndUpdate(
    filter,
    { ...update, $inc: { ...update.$inc, __v: 1 } },
    { new: true },
  );
}

// Danh sách/lịch sử: luôn chỉ completed/cancelled — draft và confirming không bao giờ lọt ra ngoài
function buildListFilter(params: OrderListFilter): QueryFilter<IOrder> {
  const {
    employeeId,
    customerId,
    status,
    returnStatus,
    paymentMethod,
    from,
    to,
    search,
  } = params;

  const filter: QueryFilter<IOrder> = {
    status: status ?? { $in: [...ORDER_HISTORY_STATUSES] },
  };
  if (employeeId !== undefined) {
    filter.employeeId = employeeId;
  }
  if (customerId !== undefined) {
    filter.customerId = customerId;
  }
  if (returnStatus !== undefined) {
    filter.returnStatus = returnStatus;
  }
  if (paymentMethod !== undefined) {
    filter.paymentMethod = paymentMethod;
  }
  if (from !== undefined || to !== undefined) {
    filter.confirmedAt = {
      ...(from !== undefined ? { $gte: from } : {}),
      ...(to !== undefined ? { $lte: to } : {}),
    };
  }
  if (search !== undefined && search.trim() !== '') {
    filter.orderCode = new RegExp(escapeRegex(search.trim()), 'i');
  }
  return filter;
}

// "-confirmedAt" → { confirmedAt: -1, _id: -1 }; thêm _id để thứ tự ổn định giữa các trang
function toSortSpec(sort: OrderSort): Record<string, 1 | -1> {
  const direction = sort.startsWith('-') ? -1 : 1;
  const field = sort.replace(/^-/, '');
  return { [field]: direction, _id: direction };
}

async function list(params: ListOrdersParams): Promise<ListOrdersResult> {
  const { page, limit, sort, ...filterParams } = params;
  const filter = buildListFilter(filterParams);

  const [items, totalItems] = await Promise.all([
    OrderModel.find(filter)
      .select('-items')
      .sort(toSortSpec(sort))
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<OrderSummary[]>(),
    OrderModel.countDocuments(filter),
  ]);

  return { items, totalItems };
}

export const orderRepository = {
  create,
  findById,
  findDraftsByEmployeeId,
  deleteDraftById,
  existsByCustomerId,
  findOneAndUpdateVersioned,
  list,
};
