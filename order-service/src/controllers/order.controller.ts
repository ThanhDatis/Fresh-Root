import type { Request, Response } from 'express';

import { orderService } from '../services/order.service';
import { sendPaginated, sendSuccess } from '../utils/apiResponse';
import { getServiceCallContext } from '../utils/requestContext';
import type {
  CancelOrderInput,
  ConfirmOrderInput,
  CreateOrderInput,
  ListOrdersQuery,
  ReturnOrderInput,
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

async function listOrders(req: Request, res: Response): Promise<void> {
  const { items, pagination } = await orderService.listOrders(
    req.query as unknown as ListOrdersQuery,
    req.user!,
  );
  sendPaginated(res, 'Lấy danh sách hóa đơn thành công', items, pagination);
}

async function getOrderDetail(req: Request, res: Response): Promise<void> {
  const result = await orderService.getOrderDetail(req.order!);
  sendSuccess(res, 200, 'Lấy chi tiết hóa đơn thành công', result);
}

async function listOrderReturns(req: Request, res: Response): Promise<void> {
  const returns = await orderService.listOrderReturns(req.order!);
  sendSuccess(res, 200, 'Lấy lịch sử trả hàng thành công', { returns });
}

async function cancelOrder(req: Request, res: Response): Promise<void> {
  const result = await orderService.cancelOrder(
    req.order!,
    req.body as CancelOrderInput,
    req.user!,
    getServiceCallContext(req),
  );
  const message = result.stockRestored
    ? 'Hủy hóa đơn thành công'
    : 'Đã hủy hóa đơn nhưng chưa chắc tồn kho được hoàn đủ — vui lòng kiểm tra tồn kho';
  sendSuccess(res, 200, message, result);
}

async function returnOrder(req: Request, res: Response): Promise<void> {
  const result = await orderService.returnOrder(
    req.order!,
    req.body as ReturnOrderInput,
    req.user!,
    getServiceCallContext(req),
  );
  const message = result.stockRestored
    ? 'Trả hàng thành công'
    : 'Đã ghi nhận trả hàng nhưng chưa chắc tồn kho được hoàn đủ — vui lòng kiểm tra tồn kho';
  sendSuccess(res, 201, message, result);
}

export const orderController = {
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
