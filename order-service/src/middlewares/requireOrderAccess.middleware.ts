import type { NextFunction, Request, Response } from 'express';

import { AppError } from '../errors/AppError';
import type { IOrder } from '../models/order.model';
import { orderRepository } from '../repositories/order.repository';

type OrderOwnership = Pick<IOrder, 'status' | 'employeeId'>;
type RequestUser = NonNullable<Request['user']>;

// Quy tắc truy cập theo :id (order-service.md mục 3):
// - draft/confirming: chỉ chủ đơn, KỂ CẢ Admin cũng không xem được nháp của người khác
// - completed/cancelled: Admin xem mọi đơn, Thu ngân chỉ đơn do mình lập
export function canAccessOrder(
  order: OrderOwnership,
  user: RequestUser,
): boolean {
  const isOwner = order.employeeId === user.userId;
  if (order.status === 'draft' || order.status === 'confirming') {
    return isOwner;
  }
  return user.role === 'admin' || isOwner;
}

// Không đủ quyền → 404 thay vì 403, để không lộ việc hóa đơn đó có tồn tại
export async function requireOrderAccess(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const order = await orderRepository.findById(req.params.id as string);

  if (!order || !req.user || !canAccessOrder(order, req.user)) {
    next(new AppError(404, 'Không tìm thấy hóa đơn', 'ORDER_NOT_FOUND'));
    return;
  }

  req.order = order;
  next();
}
