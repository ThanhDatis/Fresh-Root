import type { Request } from 'express';

// Thông tin cần forward khi gọi sang service khác: token của Employee đang thao tác + requestId để nối log
export interface ServiceCallContext {
  authorization: string;
  requestId?: string;
}

export function getServiceCallContext(req: Request): ServiceCallContext {
  const authorization = req.headers.authorization ?? '';
  return typeof req.id === 'string'
    ? { authorization, requestId: req.id }
    : { authorization };
}
