# desklab-video-site

Trang quản lý riêng cho video ngắn DeskLab (TikTok và Facebook Reels). Trạng thái đăng, link bài đăng và ghi chú dùng chung giữa các thiết bị qua SQLite. Các tệp video và ảnh bìa vẫn phục vụ công khai ở `/media/`.

## Chạy cục bộ

Cần Node.js 22. Không cần cài gói npm. Đặt mật khẩu quản lý và chạy máy chủ, rồi mở [trang quản lý cục bộ](http://localhost:3000/).

```powershell
$env:MANAGER_PASSWORD = 'mat-khau-cuc-bo'
$env:MEDIA_DIR = './media'
npm start
```

Trên Bash, dùng `MANAGER_PASSWORD='mat-khau-cuc-bo' MEDIA_DIR=./media npm start`. Trỏ `MEDIA_DIR` đến thư mục video đã xuất có các thư mục con `cases/`, `cases-sfx/` và `flagship/`.

| Biến môi trường | Mặc định hoặc mục đích |
| --- | --- |
| `PORT` | `3000` |
| `DATA_DIR` | `./data` chứa `manager.db`, `secret.key` và bản sao lưu JSON hằng ngày của bài đăng, ghi chú, số liệu bài đăng (giữ 14 bản) |
| `MEDIA_DIR` | `./media` chứa video và ảnh bìa |
| `MANAGER_PASSWORD` | Chủ trang đặt mật khẩu. Khi bỏ trống, trang quản lý trả về HTTP 503. |
| `PUBLIC_BASE_URL` | `https://desklab-video.yan.io.vn`, dùng để hiển thị URL chuyển hướng cho bước kết nối |
| `UMAMI_USERNAME`, `UMAMI_PASSWORD` | Tài khoản Umami có quyền xem báo cáo của website. Để trống một trong hai biến thì không đồng bộ. |
| `UMAMI_URL` | `https://stats.yan.io.vn` |
| `UMAMI_WEBSITE_ID` | `fa10d8ad-a609-445e-93f2-14ac92d80856` |
| `META_APP_ID`, `TIKTOK_CLIENT_KEY` | Hiển thị trạng thái cấu hình trong mục Kết nối |

Umami đồng bộ 60 ngày kể từ lần đầu chạy thành công, rồi tự làm mới hôm nay và hôm qua mỗi giờ. Có thể bấm **Đồng bộ ngay** trong mục **Kết nối**. Mục **Thống kê** cộng số liệu mới nhất của mỗi bài trong khoảng ngày đã chọn theo giờ Việt Nam. CSV dùng toàn bộ lịch sử. Lượt vào từ link bio tính vào tổng của từng nền tảng.

Chạy `node --test` để kiểm tra máy chủ và `node tests/e2e.mjs` để chạy kiểm tra Chromium qua Playwright có sẵn trong `../excel-lab/node_modules`.

## Coolify

Build bằng `Dockerfile`, đặt cổng dịch vụ thành `3000` và dùng `/healthz` để kiểm tra sức khỏe. Chủ trang đặt `MANAGER_PASSWORD` trong Coolify. Gắn hai thư mục trên VPS và cấp quyền cho người dùng `node` trong container đọc media và ghi dữ liệu.

| Thư mục VPS | Đường dẫn trong container |
| --- | --- |
| `/data/desklab-video` | `/app/media` |
| `/data/desklab-video-db` | `/app/data` |

Để cập nhật danh mục, render video trong `desklab-video/motion-guide` rồi chạy `node export-site.mjs` tại đó. Máy chủ cập nhật dữ liệu danh mục từ `site/manager-data.js` khi khởi động.
