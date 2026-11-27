import 'express';

import type { OrderDocument } from '../repositories/order.repository';

declare global {
  namespace Express {
    interface Request {
      user?: {
        userId: string;
        role: 'admin' | 'cashier';
        fullName?: string | undefined;
      };
      // Nạp bởi requireOrderAccess — các middleware/controller phía sau dùng lại, không query lần nữa
      order?: OrderDocument;
    }
  }
}
