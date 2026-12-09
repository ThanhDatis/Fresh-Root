import swaggerJSDoc from 'swagger-jsdoc';

import { env } from './env.config';

const apiGlob =
  env.NODE_ENV === 'production'
    ? './dist/routes/**/*.js'
    : './src/routes/**/*.ts';

const swaggerSpec = swaggerJSDoc({
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'FreshRoot POS — Order Service API',
      version: '1.0.0',
      description:
        'API documentation cho order-service (Hóa đơn POS, Trả hàng, Khách hàng).',
    },
    servers: [{ url: `http://localhost:${env.PORT}` }],
    tags: [
      { name: 'Order', description: 'Hóa đơn nháp, xác nhận thanh toán, hủy' },
      { name: 'Return', description: 'Trả hàng theo hóa đơn gốc' },
      { name: 'Customer', description: 'Khách hàng, import/export' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      },
      schemas: {
        ApiErrorResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: false },
            message: { type: 'string' },
            code: {
              type: 'string',
              example: 'ORDER_NOT_FOUND',
              description: 'Mã lỗi nghiệp vụ — FE rẽ nhánh theo field này',
            },
            errors: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  field: { type: 'string' },
                  message: { type: 'string' },
                  code: { type: 'string' },
                },
              },
            },
            requestId: { type: 'string' },
          },
        },
        Pagination: {
          type: 'object',
          properties: {
            page: { type: 'integer' },
            limit: { type: 'integer' },
            totalItems: { type: 'integer' },
            totalPages: { type: 'integer' },
          },
        },

        // ---------- Order ----------
        OrderItem: {
          type: 'object',
          properties: {
            _id: {
              type: 'string',
              description:
                'Dùng làm _id khi sửa nháp và orderItemId khi trả hàng',
            },
            productId: { type: 'string' },
            productNameSnapshot: { type: 'string' },
            barcodeSnapshot: { type: 'string' },
            unitName: { type: 'string', example: 'Thùng' },
            unitPriceSnapshot: { type: 'number' },
            quantity: { type: 'number', example: 2 },
            lineDiscount: { type: 'number' },
            lineTotal: {
              type: 'number',
              description: 'round(unitPriceSnapshot × quantity) − lineDiscount',
            },
            allocatedOrderDiscount: {
              type: 'number',
              description: 'Phần giảm giá hóa đơn phân bổ vào dòng',
            },
            finalLineTotal: {
              type: 'number',
              description: 'Số tiền khách thực trả cho dòng',
            },
            returnedQuantity: { type: 'number' },
            refundedAmount: { type: 'number' },
          },
        },
        Order: {
          type: 'object',
          properties: {
            _id: { type: 'string' },
            orderCode: {
              type: 'string',
              example: 'HD0001',
              description: 'Chỉ có sau khi xác nhận thanh toán',
            },
            status: {
              type: 'string',
              enum: ['draft', 'confirming', 'completed', 'cancelled'],
            },
            returnStatus: { type: 'string', enum: ['none', 'partial', 'full'] },
            saleMode: { type: 'string', enum: ['quick', 'normal', 'delivery'] },
            customerId: { type: 'string', nullable: true },
            customerNameSnapshot: { type: 'string' },
            employeeId: { type: 'string' },
            employeeNameSnapshot: { type: 'string' },
            items: {
              type: 'array',
              items: { $ref: '#/components/schemas/OrderItem' },
            },
            subtotal: { type: 'number' },
            orderDiscount: { type: 'number' },
            totalAmount: { type: 'number' },
            paymentMethod: { type: 'string', enum: ['cash', 'bank_transfer'] },
            fundType: { type: 'string', enum: ['cash', 'bank'] },
            amountReceived: { type: 'number' },
            changeAmount: { type: 'number' },
            note: { type: 'string' },
            cancelReason: { type: 'string' },
            cancelledBy: { type: 'string' },
            cancelledAt: { type: 'string', format: 'date-time' },
            confirmedAt: { type: 'string', format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        OrderItemInput: {
          type: 'object',
          required: ['productId', 'unitName', 'quantity'],
          properties: {
            productId: { type: 'string' },
            unitName: { type: 'string', example: 'Thùng' },
            quantity: {
              type: 'number',
              example: 2,
              description: '> 0, tối đa 3 chữ số thập phân',
            },
            lineDiscount: {
              type: 'integer',
              minimum: 0,
              default: 0,
              description: 'VNĐ, không vượt thành tiền của dòng',
            },
          },
        },
        OrderCreateRequest: {
          type: 'object',
          required: ['saleMode'],
          properties: {
            saleMode: { type: 'string', enum: ['quick', 'normal', 'delivery'] },
            customerId: { type: 'string', nullable: true },
            note: { type: 'string' },
            orderDiscount: {
              type: 'integer',
              minimum: 0,
              default: 0,
              description: 'VNĐ, không vượt tổng tiền hàng',
            },
            items: {
              type: 'array',
              maxItems: 200,
              default: [],
              items: { $ref: '#/components/schemas/OrderItemInput' },
            },
          },
        },
        OrderUpdateRequest: {
          type: 'object',
          description: 'Gửi ít nhất 1 field',
          properties: {
            saleMode: { type: 'string', enum: ['quick', 'normal', 'delivery'] },
            customerId: {
              type: 'string',
              nullable: true,
              description: 'null = bỏ chọn khách',
            },
            note: { type: 'string' },
            orderDiscount: { type: 'integer', minimum: 0 },
            items: {
              type: 'array',
              maxItems: 200,
              items: {
                allOf: [
                  { $ref: '#/components/schemas/OrderItemInput' },
                  {
                    type: 'object',
                    properties: {
                      _id: {
                        type: 'string',
                        description: 'Có = dòng cũ, không có = dòng mới',
                      },
                    },
                  },
                ],
              },
            },
          },
        },
        OrderResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: true },
            message: { type: 'string' },
            data: {
              type: 'object',
              properties: { order: { $ref: '#/components/schemas/Order' } },
            },
          },
        },
        OrderListResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: true },
            message: { type: 'string' },
            data: {
              type: 'array',
              description: 'Bản tóm tắt — giống Order nhưng KHÔNG có items',
              items: { $ref: '#/components/schemas/Order' },
            },
            pagination: { $ref: '#/components/schemas/Pagination' },
          },
        },

        // ---------- Return ----------
        ReturnSummary: {
          type: 'object',
          properties: {
            _id: { type: 'string' },
            returnCode: { type: 'string', example: 'TH0001' },
            totalRefundAmount: { type: 'number' },
            refundMethod: { type: 'string', enum: ['cash', 'debt_deduction'] },
            reason: {
              type: 'string',
              enum: ['defective', 'changed_mind', 'wrong_delivery', 'other'],
            },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        ReturnRecord: {
          type: 'object',
          properties: {
            _id: { type: 'string' },
            returnCode: { type: 'string', example: 'TH0001' },
            requestId: { type: 'string' },
            orderId: { type: 'string' },
            orderCodeSnapshot: { type: 'string', example: 'HD0001' },
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  orderItemId: { type: 'string' },
                  productId: { type: 'string' },
                  productNameSnapshot: { type: 'string' },
                  unitName: { type: 'string' },
                  unitPriceSnapshot: { type: 'number' },
                  quantity: { type: 'number' },
                  refundAmount: { type: 'number' },
                },
              },
            },
            totalRefundAmount: { type: 'number' },
            reason: {
              type: 'string',
              enum: ['defective', 'changed_mind', 'wrong_delivery', 'other'],
            },
            reasonNote: { type: 'string' },
            refundMethod: { type: 'string', enum: ['cash', 'debt_deduction'] },
            refundFundType: { type: 'string', enum: ['cash', 'bank'] },
            employeeId: { type: 'string' },
            employeeNameSnapshot: { type: 'string' },
            stockRestored: {
              type: 'boolean',
              description:
                'false = chưa chắc kho được cộng lại đủ, cần Admin đối soát',
            },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        ReturnCreateRequest: {
          type: 'object',
          required: ['requestId', 'items', 'reason', 'refundMethod'],
          properties: {
            requestId: {
              type: 'string',
              format: 'uuid',
              description:
                'FE sinh mới cho mỗi lần bấm "Trả hàng", gửi lại đúng giá trị khi retry',
            },
            items: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                required: ['orderItemId', 'quantity'],
                properties: {
                  orderItemId: {
                    type: 'string',
                    description: '_id của dòng trong order.items',
                  },
                  quantity: {
                    type: 'number',
                    description:
                      '> 0, tối đa 3 chữ số thập phân, không vượt số còn trả được',
                  },
                },
              },
            },
            reason: {
              type: 'string',
              enum: ['defective', 'changed_mind', 'wrong_delivery', 'other'],
            },
            reasonNote: {
              type: 'string',
              maxLength: 500,
              description: 'Bắt buộc khi reason = other',
            },
            refundMethod: { type: 'string', enum: ['cash', 'debt_deduction'] },
            refundFundType: {
              type: 'string',
              enum: ['cash', 'bank'],
              description:
                'Chỉ dùng khi refundMethod = cash; bỏ trống → quỹ đã nhận tiền lúc thanh toán',
            },
          },
        },

        // ---------- Customer ----------
        Customer: {
          type: 'object',
          properties: {
            _id: { type: 'string' },
            customerCode: { type: 'string', example: 'KH0001' },
            name: { type: 'string' },
            phone: { type: 'string', example: '0912345678' },
            email: { type: 'string' },
            address: { type: 'string' },
            customerGroup: {
              type: 'string',
              enum: ['retail', 'wholesale', 'vip'],
            },
            note: { type: 'string' },
            status: { type: 'string', enum: ['active', 'blocked'] },
            totalSpent: { type: 'number' },
            orderCount: { type: 'integer' },
            lastPurchaseAt: { type: 'string', format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        CustomerCreateRequest: {
          type: 'object',
          required: ['name', 'phone'],
          properties: {
            name: { type: 'string', example: 'Nguyễn Văn A' },
            phone: {
              type: 'string',
              example: '+84 912 345 678',
              description: 'Được chuẩn hóa về dạng 0xxxxxxxxx trước khi lưu',
            },
            email: { type: 'string', description: '"" = bỏ trống' },
            address: { type: 'string' },
            customerGroup: {
              type: 'string',
              enum: ['retail', 'wholesale', 'vip'],
              default: 'retail',
            },
            note: { type: 'string' },
          },
        },
        CustomerUpdateRequest: {
          type: 'object',
          description:
            'Gửi ít nhất 1 field. email/address/note = "" để xóa giá trị cũ',
          properties: {
            name: { type: 'string' },
            phone: { type: 'string' },
            email: { type: 'string' },
            address: { type: 'string' },
            customerGroup: {
              type: 'string',
              enum: ['retail', 'wholesale', 'vip'],
            },
            note: { type: 'string' },
          },
        },
        CustomerSearchItem: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            customerCode: { type: 'string' },
            name: { type: 'string' },
            phone: { type: 'string' },
            customerGroup: {
              type: 'string',
              enum: ['retail', 'wholesale', 'vip'],
            },
          },
        },
        CustomerResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: true },
            message: { type: 'string' },
            data: {
              type: 'object',
              properties: {
                customer: { $ref: '#/components/schemas/Customer' },
              },
            },
          },
        },
        CustomerListResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: true },
            message: { type: 'string' },
            data: {
              type: 'array',
              items: { $ref: '#/components/schemas/Customer' },
            },
            pagination: { $ref: '#/components/schemas/Pagination' },
          },
        },
      },
    },
  },
  apis: [apiGlob],
});

export default swaggerSpec;
