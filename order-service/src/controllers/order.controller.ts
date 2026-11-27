import type { Request, Response } from 'express';

import { orderService } from '../services/order.service';
import { sendSuccess } from '../utils/apiResponse';
import { getServiceCallContext } from '../utils/requestContext';
import type {
  ConfirmOrderInput,
  CreateOrderInput,
  UpdateOrderInput,
} from '../validations/order.validation';

async function createDraft(req: Request, res: Response): Promise<void> {
  const order = await orderService.createDraft(
    req.body as CreateOrderInput,
    req.user!,
    getServiceCallContext(req),
  );
  sendSuccess(res, 201, 'Tạo hóa đơn nháp thành công', { order });
}

async function listMyDrafts(req: Request, res: Response): Promise<void> {
  const orders = await orderService.listMyDrafts(req.user!.userId);
  sendSuccess(res, 200, 'Lấy danh sách hóa đơn nháp thành công', { orders });
}

async function updateDraft(req: Request, res: Response): Promise<void> {
  const order = await orderService.updateDraft(
    req.order!,
    req.body as UpdateOrderInput,
    getServiceCallContext(req),
  );
  sendSuccess(res, 200, 'Cập nhật hóa đơn nháp thành công', { order });
}

async function deleteDraft(req: Request, res: Response): Promise<void> {
  await orderService.deleteDraft(req.order!);
  sendSuccess(res, 200, 'Xóa hóa đơn nháp thành công', null);
}

async function confirmOrder(req: Request, res: Response): Promise<void> {
  const order = await orderService.confirmOrder(
    req.order!,
    req.body as ConfirmOrderInput,
    getServiceCallContext(req),
  );
  sendSuccess(res, 200, 'Thanh toán thành công', { order });
}

export const orderController = {
  createDraft,
  listMyDrafts,
  updateDraft,
  deleteDraft,
  confirmOrder,
};
