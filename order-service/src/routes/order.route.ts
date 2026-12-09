import { Router } from 'express';

import { orderController } from '../controllers/order.controller';
import { requireOrderAccess } from '../middlewares/requireOrderAccess.middleware';
import { requireOrderStatus } from '../middlewares/requireOrderStatus.middleware';
import { requireRole } from '../middlewares/requireRole.middleware';
import { validate } from '../middlewares/validate.middleware';
import { validateObjectId } from '../middlewares/validateObjectId.middleware';
import { verifyToken } from '../middlewares/verifyToken.middleware';
import {
  cancelOrderSchema,
  confirmOrderSchema,
  createOrderSchema,
  listOrdersQuerySchema,
  returnOrderSchema,
  updateOrderSchema,
} from '../validations/order.validation';

const router = Router();

router.use(verifyToken);

const requireDraft = requireOrderStatus(['draft'], {
  code: 'ORDER_NOT_EDITABLE',
  message: 'Chỉ sửa/xóa được hóa đơn đang ở trạng thái nháp',
});

// ⚠️ Route tĩnh (/drafts, sau này /export) phải đăng ký TRƯỚC /:id

/**
 * @swagger
 * /orders:
 *   post:
 *     tags: [Order]
 *     summary: Tạo hóa đơn nháp — giá lấy từ product-service, chưa trừ kho
 *     description: Cho phép items rỗng (POS mở tab mới trước khi quét hàng). Chưa cấp orderCode.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/OrderCreateRequest'
 *     responses:
 *       201:
 *         description: Tạo thành công
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/OrderResponse'
 *       400:
 *         description: Dữ liệu không hợp lệ — trùng dòng, số lượng sai, giảm giá vượt thành tiền (VALIDATION_FAILED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Không tìm thấy khách hàng (CUSTOMER_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: Sản phẩm/đơn vị không tồn tại (ORDER_PRODUCT_NOT_FOUND), sản phẩm ngừng bán (ORDER_PRODUCT_INACTIVE), khách bị khóa (CUSTOMER_BLOCKED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       502:
 *         description: product-service trả lỗi (PRODUCT_SERVICE_ERROR)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       503:
 *         description: Không kết nối được product-service (PRODUCT_SERVICE_UNAVAILABLE)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
router.post('/', validate(createOrderSchema), orderController.createDraft);

/**
 * @swagger
 * /orders/drafts:
 *   get:
 *     tags: [Order]
 *     summary: Danh sách hóa đơn nháp của CHÍNH MÌNH — để POS khôi phục các tab sau khi reload
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Danh sách nháp, cũ trước mới sau
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     orders:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Order' }
 */
router.get('/drafts', orderController.listMyDrafts);

/**
 * @swagger
 * /orders/{id}:
 *   patch:
 *     tags: [Order]
 *     summary: Sửa hóa đơn nháp (chỉ chủ đơn, chỉ khi draft)
 *     description: |
 *       items (nếu gửi) THAY THẾ toàn bộ danh sách dòng:
 *       - dòng có _id → giữ nguyên giá snapshot, chỉ đổi quantity/lineDiscount (bỏ trống lineDiscount = giữ giá trị cũ)
 *       - dòng không có _id → dòng mới, lấy giá từ product-service
 *       - dòng cũ không có trong mảng → bị xóa
 *
 *       customerId: null = bỏ chọn khách.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/OrderUpdateRequest'
 *     responses:
 *       200:
 *         description: Sửa thành công
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/OrderResponse'
 *       400:
 *         description: Dữ liệu không hợp lệ — _id không thuộc hóa đơn, đổi sản phẩm của dòng cũ, giảm giá vượt (VALIDATION_FAILED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Không tìm thấy hoặc không phải chủ đơn (ORDER_NOT_FOUND), khách không tồn tại (CUSTOMER_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: Hóa đơn vừa bị request khác thay đổi (ORDER_STATE_CONFLICT) — tải lại rồi thử lại
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: Không còn là nháp (ORDER_NOT_EDITABLE), sản phẩm không hợp lệ (ORDER_PRODUCT_NOT_FOUND / ORDER_PRODUCT_INACTIVE), khách bị khóa (CUSTOMER_BLOCKED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       503:
 *         description: Không kết nối được product-service (PRODUCT_SERVICE_UNAVAILABLE)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
router.patch(
  '/:id',
  validateObjectId('id'),
  validate(updateOrderSchema),
  requireOrderAccess,
  requireDraft,
  orderController.updateDraft,
);

/**
 * @swagger
 * /orders/{id}:
 *   delete:
 *     tags: [Order]
 *     summary: Xóa hóa đơn nháp — xóa cứng (đóng tab bỏ dở tại POS)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Xóa thành công
 *       404:
 *         description: Không tìm thấy hoặc không phải chủ đơn (ORDER_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: Không còn là nháp (ORDER_NOT_EDITABLE)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
router.delete(
  '/:id',
  validateObjectId('id'),
  requireOrderAccess,
  requireDraft,
  orderController.deleteDraft,
);

/**
 * @swagger
 * /orders/{id}/confirm:
 *   post:
 *     tags: [Order]
 *     summary: Xác nhận thanh toán — trừ kho, cấp orderCode, draft → completed (chỉ chủ đơn)
 *     description: |
 *       - Giá KHÔNG lấy lại từ product-service (dùng giá snapshot lúc thêm vào giỏ); tồn kho chỉ bị chặn ở bước này.
 *       - Bấm đúp / 2 tab gọi cùng lúc: chỉ 1 request thành công, request còn lại nhận 409.
 *       - Nhận 503 PRODUCT_SERVICE_UNAVAILABLE: KHÔNG biết kho đã bị trừ chưa, hóa đơn giữ ở `confirming` — FE không được tự gọi lại, cần Admin kiểm tra.
 *       - Mất phản hồi rồi gọi lại mà nhận 422 ORDER_NOT_DRAFT: có thể lần trước đã thành công → GET hóa đơn để kiểm tra.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [paymentMethod]
 *             properties:
 *               paymentMethod: { type: string, enum: [cash, bank_transfer] }
 *               amountReceived:
 *                 type: integer
 *                 minimum: 0
 *                 description: Bắt buộc khi cash, phải >= totalAmount. Bỏ qua khi bank_transfer
 *     responses:
 *       200:
 *         description: Thanh toán thành công — trả hóa đơn đầy đủ để in
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/OrderResponse'
 *       400:
 *         description: Thiếu paymentMethod / amountReceived (VALIDATION_FAILED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Không tìm thấy hoặc không phải chủ đơn (ORDER_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: Đang được xác nhận bởi request khác (ORDER_CONFIRM_IN_PROGRESS) hoặc nháp vừa bị sửa ở nơi khác (ORDER_STATE_CONFLICT)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: |
 *           ORDER_NOT_DRAFT, ORDER_EMPTY, ORDER_PAYMENT_INSUFFICIENT,
 *           ORDER_INSUFFICIENT_STOCK (errors[].field = items.{index} của dòng thiếu — hóa đơn trở lại nháp),
 *           ORDER_PRODUCT_NOT_FOUND (sản phẩm/đơn vị không còn tồn tại — hóa đơn trở lại nháp)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       500:
 *         description: Không chốt được hóa đơn sau khi trừ kho (ORDER_CONFIRM_FAILED) — đã cố hoàn kho, đọc message để biết kết quả
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       502:
 *         description: product-service trả lỗi khác khi trừ kho (PRODUCT_SERVICE_ERROR) — hóa đơn trở lại nháp
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       503:
 *         description: Không rõ kết quả trừ kho (PRODUCT_SERVICE_UNAVAILABLE) — hóa đơn giữ ở confirming, cần Admin kiểm tra
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
router.post(
  '/:id/confirm',
  validateObjectId('id'),
  validate(confirmOrderSchema),
  requireOrderAccess,
  orderController.confirmOrder,
);

/**
 * @swagger
 * /orders/{id}/cancel:
 *   post:
 *     tags: [Order]
 *     summary: Hủy hóa đơn (chỉ Admin) — chỉ khi completed và chưa có phiếu trả hàng, hoàn lại tồn kho
 *     description: |
 *       - Bấm đúp / gọi trùng: chỉ 1 request hoàn kho, request còn lại nhận ORDER_ALREADY_CANCELLED.
 *       - data.stockRestored = false: hóa đơn ĐÃ bị hủy nhưng chưa chắc tồn kho được cộng lại đủ
 *         (product-service lỗi giữa chừng hoặc không phản hồi) → FE hiện cảnh báo, Admin kiểm tra tồn kho.
 *       - Thu ngân muốn hoàn hàng cho khách → dùng luồng Trả hàng.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [cancelReason]
 *             properties:
 *               cancelReason: { type: string, maxLength: 500, example: 'Nhập sai sản phẩm' }
 *     responses:
 *       200:
 *         description: Đã hủy hóa đơn
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     order: { $ref: '#/components/schemas/Order' }
 *                     stockRestored:
 *                       type: boolean
 *                       description: false = cần Admin kiểm tra tồn kho
 *       400:
 *         description: Thiếu lý do hủy (VALIDATION_FAILED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       403:
 *         description: Không phải Admin (AUTH_FORBIDDEN)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Không tìm thấy hóa đơn (ORDER_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: Hóa đơn vừa bị thay đổi ở nơi khác (ORDER_STATE_CONFLICT)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: ORDER_ALREADY_CANCELLED, ORDER_INVALID_STATUS_FOR_CANCEL (chưa thanh toán), ORDER_HAS_RETURNS (đã có phiếu trả hàng)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       502:
 *         description: product-service từ chối hoàn kho trước khi đụng vào kho (PRODUCT_SERVICE_ERROR) — hóa đơn CHƯA bị hủy, có thể thử lại
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
router.post(
  '/:id/cancel',
  requireRole('admin'),
  validateObjectId('id'),
  validate(cancelOrderSchema),
  requireOrderAccess,
  orderController.cancelOrder,
);

/**
 * @swagger
 * /orders/{id}/return:
 *   post:
 *     tags: [Return]
 *     summary: Trả hàng — trả một phần hoặc toàn bộ, hoàn tồn kho, tạo phiếu trả (Thu ngân với đơn của mình, Admin mọi đơn)
 *     description: |
 *       - requestId: FE sinh UUID MỚI cho mỗi lần bấm "Trả hàng" và gửi lại ĐÚNG requestId đó khi retry.
 *         Gửi trùng requestId → trả lại đúng phiếu đã tạo (không trả hàng 2 lần).
 *       - Tiền hoàn tính theo số khách thực trả (đã trừ giảm giá dòng và phần giảm giá hóa đơn), tính lũy kế.
 *       - Nhận 409 ORDER_STATE_CONFLICT: hóa đơn vừa bị thay đổi (lần trả khác / bị hủy) → tải lại hóa đơn rồi thử lại.
 *       - data.stockRestored = false: đã ghi nhận trả hàng nhưng chưa chắc tồn kho được cộng đủ → cảnh báo, Admin kiểm tra.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ReturnCreateRequest'
 *     responses:
 *       201:
 *         description: Trả hàng thành công (hoặc gửi trùng requestId — trả lại phiếu cũ)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     returnRecord: { $ref: '#/components/schemas/ReturnRecord' }
 *                     order: { $ref: '#/components/schemas/Order' }
 *                     stockRestored: { type: boolean }
 *       400:
 *         description: Dữ liệu không hợp lệ — requestId sai, trùng dòng, orderItemId không thuộc hóa đơn, lý do "other" thiếu ghi chú (VALIDATION_FAILED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: Không tìm thấy hoặc không có quyền (ORDER_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       409:
 *         description: Hóa đơn vừa bị thay đổi (ORDER_STATE_CONFLICT), requestId đã dùng cho hóa đơn khác (RETURN_REQUEST_ID_CONFLICT)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       422:
 *         description: Hóa đơn chưa thanh toán / đã hủy / đã trả hết (ORDER_INVALID_STATUS_FOR_RETURN), trả vượt số còn lại (RETURN_QUANTITY_EXCEEDS)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       502:
 *         description: product-service từ chối hoàn kho trước khi đụng vào kho (PRODUCT_SERVICE_ERROR) — CHƯA ghi nhận trả hàng, thử lại được
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
router.post(
  '/:id/return',
  validateObjectId('id'),
  validate(returnOrderSchema),
  requireOrderAccess,
  orderController.returnOrder,
);

/**
 * @swagger
 * /orders:
 *   get:
 *     tags: [Order]
 *     summary: Danh sách / lịch sử hóa đơn — chỉ completed và cancelled, KHÔNG BAO GIỜ có nháp
 *     description: |
 *       - Thu ngân: luôn chỉ thấy hóa đơn do mình lập (employeeId trên query bị bỏ qua).
 *       - Admin: xem toàn bộ, lọc theo employeeId tùy chọn.
 *       - Mỗi phần tử KHÔNG có items — xem chi tiết các dòng qua GET /orders/{id}.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date-time, example: '2026-12-01T00:00:00+07:00' }
 *         description: Lọc theo confirmedAt, ISO 8601 có múi giờ
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date-time, example: '2026-12-01T23:59:59+07:00' }
 *         description: Lọc theo confirmedAt, ISO 8601 có múi giờ
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [completed, cancelled] }
 *       - in: query
 *         name: returnStatus
 *         schema: { type: string, enum: [none, partial, full] }
 *       - in: query
 *         name: paymentMethod
 *         schema: { type: string, enum: [cash, bank_transfer] }
 *       - in: query
 *         name: customerId
 *         schema: { type: string }
 *       - in: query
 *         name: employeeId
 *         schema: { type: string }
 *         description: Chỉ có tác dụng với Admin
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Tìm theo mã hóa đơn (chứa từ khóa, không phân biệt hoa thường)
 *       - in: query
 *         name: sort
 *         schema:
 *           type: string
 *           default: '-confirmedAt'
 *           enum: ['-confirmedAt', confirmedAt, '-totalAmount', totalAmount]
 *     responses:
 *       200:
 *         description: Lấy danh sách thành công
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/OrderListResponse'
 *       400:
 *         description: Query không hợp lệ (VALIDATION_FAILED)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
router.get(
  '/',
  validate(listOrdersQuerySchema, 'query'),
  orderController.listOrders,
);

/**
 * @swagger
 * /orders/{id}:
 *   get:
 *     tags: [Order]
 *     summary: Chi tiết hóa đơn kèm tóm tắt các phiếu trả hàng
 *     description: Nháp chỉ chủ đơn xem được (kể cả Admin cũng không). Hóa đơn đã hoàn tất — Admin xem mọi đơn, Thu ngân chỉ đơn của mình.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Lấy chi tiết thành công
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     order: { $ref: '#/components/schemas/Order' }
 *                     returns:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/ReturnSummary' }
 *       404:
 *         description: Không tìm thấy hoặc không có quyền xem (ORDER_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
router.get(
  '/:id',
  validateObjectId('id'),
  requireOrderAccess,
  orderController.getOrderDetail,
);

/**
 * @swagger
 * /orders/{id}/returns:
 *   get:
 *     tags: [Return]
 *     summary: Lịch sử các phiếu trả hàng của 1 hóa đơn (mới nhất trước)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Lấy lịch sử thành công
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     returns:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/ReturnRecord' }
 *       404:
 *         description: Không tìm thấy hoặc không có quyền xem (ORDER_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
router.get(
  '/:id/returns',
  validateObjectId('id'),
  requireOrderAccess,
  orderController.listOrderReturns,
);

export default router;
