// Escape ký tự đặc biệt trước khi đưa từ khóa người dùng nhập vào RegExp (chống regex injection / lỗi cú pháp)
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
