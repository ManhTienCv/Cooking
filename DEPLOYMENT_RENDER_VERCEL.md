# Hướng Dẫn Triển Khai Production (Vercel + Render + Neon PostgreSQL)

Tài liệu này mô tả cấu hình triển khai thực tế của hệ thống **CookingBoy & KitchenCook** (mô hình D2C Direct Store):
- **Frontend Web Application (React 19 + Vite 8)**: `https://cooking-lemon.vercel.app` (Vercel)
- **Backend API (Express 5 + TypeScript)**: `https://cooking-api-uyfj.onrender.com` (Render)
- **PostgreSQL 16 Database**: **Neon.tech** (Serverless PostgreSQL, không tự xóa sau 30 ngày)

---

## BƯỚC 1: KHỞI TẠO DATABASE POSTGRESQL TRÊN NEON

1. Đăng nhập [Neon Console](https://console.neon.tech) và tạo Project (PostgreSQL 16).
2. Lấy chuỗi kết nối **Connection String** (có `?sslmode=require`), dạng:
   `postgresql://<user>:<password>@<host>.neon.tech/<database>?sslmode=require`
3. Xác nhận đúng tên database (ví dụ `CookingWeb`) trước khi dán vào `DATABASE_URL` trên Render.

---

## BƯỚC 2: DEPLOY BACKEND API LÊN RENDER

1. Trên [Render Dashboard](https://dashboard.render.com), tạo **Web Service** trỏ tới repo Git:
   - **Root Directory**: `api`
   - **Runtime**: `Node`
   - **Build Command**:
     ```bash
     npm install && npm run build && npm run db:setup -- --no-create-db
     ```
   - **Start Command**:
     ```bash
     npm start
     ```
   - **Health Check Path**: `/api/healthz`
2. Thiết lập **Environment Variables** trên Render:

| Tên Biến (Key) | Giá Trị (Value) | Ghi Chú |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` | Bắt buộc |
| `DATABASE_URL` | *(Neon Connection String)* | Bắt buộc (`sslmode=require`) |
| `SESSION_SECRET` | *(Chuỗi ngẫu nhiên >= 32 ký tự)* | Bắt buộc |
| `CORS_ORIGIN` | `https://cooking-lemon.vercel.app` | Bắt buộc — không dùng wildcard |
| `ADMIN_EMAIL` | *(Email quản trị riêng)* | Chỉ tạo khi chưa tồn tại, không ghi đè pass cũ |
| `ADMIN_PASSWORD` | *(Mật khẩu mạnh >= 12 ký tự)* | Để đổi pass Admin có sẵn, chạy `npm run admin:create -- --update-password` |
| `RECAPTCHA_SECRET_KEY` | *(Secret key reCAPTCHA v3)* | Bắt buộc khi kích hoạt chống bot |
| `RECAPTCHA_MIN_SCORE` | `0.5` | Ngưỡng điểm reCAPTCHA v3 |
| `GOOGLE_CLIENT_ID` | *(OAuth 2.0 Client ID)* | Bắt buộc cho Đăng nhập Google |
| `MOMO_PARTNER_CODE` / `MOMO_ACCESS_KEY` / `MOMO_SECRET_KEY` | *(Credential cổng MoMo)* | Dùng sandbox hoặc production tương ứng |
| `MOMO_REDIRECT_URL` | `https://cooking-api-uyfj.onrender.com/payment/momo/callback` | Bắt buộc trên Production |
| `MOMO_IPN_URL` | `https://cooking-api-uyfj.onrender.com/api/v1/payment/momo/ipn` | Bắt buộc trên Production |
| `GHN_API_TOKEN` / `GHN_SHOP_ID` | *(Token & ShopId GHN)* | Bỏ trống hệ thống tự fallback biểu phí nội bộ |
| `GHN_VERIFY_SSL` | `true` | Luôn bật xác thực TLS |
| `GHN_MAX_COD_AMOUNT` | `50000000` | Hạn mức thu hộ COD tối đa (VNĐ) |
| `GROQ_API_KEY` / `GEMINI_API_KEY` / `AI_API_KEY` | *(API key LLM)* | Dùng cho gợi ý sản phẩm & thực đơn AI (`GEMINI_MODEL` tùy chọn) |
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | *(Cloudinary — khuyến nghị)* | Nếu bỏ trống, ảnh được nén client-side và lưu Data URI <= 600KB |
| `MAIL_BRAND` / `BREVO_API_KEY` *(hoặc SMTP)* | *(Cấu hình gửi OTP)* | Bật `SMTP_REJECT_UNAUTHORIZED=true` trên Production |

3. *(Tùy chọn)* Nếu muốn nạp bộ dữ liệu mẫu idempotent lên DB trống (không ghi đè User/Admin thật), chạy 1 lần trong Render Shell:
   ```bash
   SEED_DEMO_DATA=true npm run db:setup -- --seed-only --no-create-db
   ```

---

## BƯỚC 3: DEPLOY FRONTEND LÊN VERCEL

1. Trên [Vercel Dashboard](https://vercel.com), import repo với **Root Directory**: `web`, **Framework Preset**: `Vite`.
2. Cấu hình **Environment Variables** trên Vercel:

| Tên Biến (Key) | Giá Trị (Value) | Ghi Chú |
| :--- | :--- | :--- |
| `VITE_API_URL` | `https://cooking-api-uyfj.onrender.com` | Không có dấu `/` cuối |
| `VITE_RECAPTCHA_SITE_KEY` | *(Site key reCAPTCHA v3)* | Đảm bảo whitelist domain `cooking-lemon.vercel.app` trên Google reCAPTCHA Admin |
| `VITE_GOOGLE_CLIENT_ID` | *(OAuth 2.0 Client ID)* | Trùng với `GOOGLE_CLIENT_ID` trên Render |

3. Các Security Headers & Content-Security-Policy được khai báo sẵn trong `web/vercel.json` và `vercel.json`.

---

## KIỂM TRA SAU DEPLOY

1. `GET https://cooking-api-uyfj.onrender.com/api/healthz` → `200 {"ok":true}`
2. `GET https://cooking-api-uyfj.onrender.com/api/readyz` → `200 {"ok":true,"db":true}`
3. Mở `https://cooking-lemon.vercel.app` (Desktop & Mobile `390×844`) kiểm tra đăng nhập, duyệt sản phẩm KitchenCook (`/shop`), công thức (`/recipes`), blog (`/blog`) và cổng Admin (`/admin/login`).
