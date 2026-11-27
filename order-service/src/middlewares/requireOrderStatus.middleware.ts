import type { NextFunction, Request, Response } from 'express';

import type { OrderStatus } from '../constants/order.constants';
import { AppError } from '../errors/AppError';

interface StatusError {
  code: string;
  message: string;
}

// Chạy SAU requireOrderAccess (dùng req.order đã nạp). Đây chỉ là lớp kiểm tra sớm để trả lỗi rõ ràng —
// các luồng đổi trạng thái vẫn phải chiếm quyền bằng update nguyên tử / khóa lạc quan ở service
export const requireOrderStatus =
  (allowed: readonly OrderStatus[], error: StatusError) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.order) {
      next(new AppError(404, 'Không tìm thấy hóa đơn', 'ORDER_NOT_FOUND'));
      return;
    }
    if (!allowed.includes(req.order.status)) {
      next(new AppError(422, error.message, error.code));
      return;
    }
    next();
  };
