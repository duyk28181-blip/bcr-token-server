# BCR Token Server

Baccarat là ngẫu nhiên: dự đoán chỉ để tham khảo, không tạo lợi thế thắng.

## Cấu trúc
- `server.js`: lấy dữ liệu, phân tích, API khách và admin
- `admin.html`: trang quản trị (`/admin`)
- `public/index.html`: trang khách (`/`)
- `render.yaml`: cấu hình Render (Blueprint)
- `.env.example`: danh sách biến môi trường

## Chạy trên máy (Node 18+)
    npm install
    ADMIN_PASSWORD=mat-khau SECRET=chuoi-bi-mat npm start

Mở http://localhost:3000 và http://localhost:3000/admin

## Deploy Render Free
1. Đẩy thư mục này lên GitHub.
2. New > Blueprint (đọc `render.yaml`), hoặc New > Web Service với build `npm install`, start `npm start`.
3. Nhập `ADMIN_PASSWORD` và `SECRET`.
4. Xem `MASTER TOKEN` trong Logs.
5. Dùng UptimeRobot ping `/health`.

Dữ liệu trong `data/` mất khi redeploy, restart hoặc ngủ. Hãy tải Backup thường xuyên.

## API
- `GET /health`
- `GET /bcr?token=...`
- `GET /bcr/all?token=...` (thêm `&full=1` để lấy toàn bộ cầu)
- `GET /bcr/:ban?token=...`

Token có thể gửi qua `?token=`, `Authorization: Bearer` hoặc `X-Token`.
