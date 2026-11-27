import { Router } from 'express';

import { orderController } from '../controllers/order.controller';
import { requireOrderAccess } from '../middlewares/requireOrderAccess.middleware';
import { requireOrderStatus } from '../middlewares/requireOrderStatus.middleware';
import { validate } from '../middlewares/validate.middleware';
import { validateObjectId } from '../middlewares/validateObjectId.middleware';
import { verifyToken } from '../middlewares/verifyToken.middleware';
import {
  confirmOrderSchema,
  createOrderSchema,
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

export default router;
