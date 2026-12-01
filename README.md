# desklab-video-site

Trang quản lý riêng cho video ngắn DeskLab (TikTok và Facebook Reels). Trạng thái đăng, link bài đăng và ghi chú dùng chung giữa các thiết bị qua SQLite. Các tệp video và ảnh bìa vẫn phục vụ công khai ở `/media/`.

## Chạy cục bộ

Cần Node.js 22. Không cần cài gói npm. Đặt mật khẩu quản lý và chạy máy chủ, rồi mở [trang quản lý cục bộ](http://localhost:3000/).

```powershell
$env:MANAGER_PASSWORD = 'mat-khau-cuc-bo'
$env:MEDIA_DIR = './media'
npm start
```

Trên Bash, dùng `MANAGER_PASSWORD='mat-khau-cuc-bo' MEDIA_DIR=./media npm start`. Trỏ `MEDIA_DIR` đến thư mục video đã xuất có các thư mục con `cases/`, `cases-sfx/`, `cases-voice/` và `flagship/`.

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
| `META_APP_ID`, `META_APP_SECRET` | Thông tin ứng dụng Meta để kết nối Trang Facebook |
| `META_LOGIN_CONFIG_ID` | Tùy chọn, mã cấu hình User access token trong Facebook Login for Business |
| `META_GRAPH_VERSION` | `v27.0` |
| `META_GRAPH_BASE`, `META_UPLOAD_BASE`, `META_OAUTH_BASE` | `https://graph.facebook.com`, `https://rupload.facebook.com`, `https://www.facebook.com` |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | Thông tin ứng dụng TikTok từ cùng một môi trường trong Developer Portal |
| `TIKTOK_AUTH_BASE`, `TIKTOK_API_BASE` | `https://www.tiktok.com`, `https://open.tiktokapis.com` |
| `TIKTOK_VERIFY_FILE_NAME`, `TIKTOK_VERIFY_FILE_CONTENT` | Tùy chọn, tên và nguyên văn tệp chữ ký để TikTok kiểm tra tại `/media/<tên tệp>` |
| `TIKTOK_REQUEST_USER_STATS` | Đặt `1` nếu ứng dụng được cấp quyền yêu cầu thêm `user.info.stats` |

Umami đồng bộ 60 ngày kể từ lần đầu chạy thành công, rồi tự làm mới hôm nay và hôm qua mỗi giờ. Có thể bấm **Đồng bộ ngay** trong mục **Kết nối**. Mục **Thống kê** cộng số liệu mới nhất của mỗi bài trong khoảng ngày đã chọn theo giờ Việt Nam. CSV dùng toàn bộ lịch sử. Lượt vào từ link bio tính vào tổng của từng nền tảng.

Khi không đặt `UMAMI_USERNAME`, phần lượt vào web được ẩn và biểu đồ dùng lượt xem từ các lần ghi nhận số liệu. Số liệu nhập tay và số liệu Facebook được tổng hợp theo lần ghi nhận mới nhất của mỗi bài.

Để kết nối Facebook, tạo Trang DeskLab và ứng dụng Business, bật Facebook Login for Business và cấp [các quyền Pages cần thiết](docs/facebook-api.md). Đăng ký `/api/connect/facebook/callback` trên đúng `PUBLIC_BASE_URL` và dùng `/privacy`, `/terms` cho biểu mẫu ứng dụng. Chủ trang cần có quyền đăng nội dung và phân tích Trang. Đặt biến môi trường trong Coolify, rồi chọn **Kết nối Facebook**. Mục **Kết nối** hỗ trợ đồng bộ ngay và ghép Reel. Đồng bộ định kỳ chạy mỗi 6 giờ.

Để kết nối TikTok, dùng Login Kit và Content Posting API (Upload to TikTok). Đăng ký `/api/connect/tiktok/callback` trên `PUBLIC_BASE_URL` và xác minh tiền tố `/media/` trong Developer Portal. Sau khi TikTok xác nhận, đánh dấu tiền tố đã xác minh trên thẻ **TikTok** trong mục **Kết nối**. Xem [cài đặt và tài liệu TikTok](docs/tiktok-api.md). Sau khi hoàn tất việc đăng trong app TikTok, dán link đầy đủ của bài đăng vào nháp tương ứng. Lượt xem và tương tác của video công khai được cập nhật sau khi đồng bộ, theo lịch mỗi 6 giờ hoặc khi bấm **Đồng bộ ngay**.

Chạy `node --test` để kiểm tra máy chủ và `node tests/e2e.mjs` để chạy kiểm tra Chromium qua Playwright có sẵn trong `../excel-lab/node_modules`. Kiểm tra TikTok, Facebook và Umami dùng máy chủ giả trên localhost.

## Coolify

Build bằng `Dockerfile`, đặt cổng dịch vụ thành `3000` và dùng `/healthz` để kiểm tra sức khỏe. Chủ trang đặt `MANAGER_PASSWORD` trong Coolify. Gắn hai thư mục trên VPS và cấp quyền cho người dùng `node` trong container đọc media và ghi dữ liệu.

| Thư mục VPS | Đường dẫn trong container |
| --- | --- |
| `/data/desklab-video` | `/app/media` |
| `/data/desklab-video-db` | `/app/data` |

Để cập nhật danh mục, render video trong `desklab-video/motion-guide` rồi chạy `node export-site.mjs` tại đó. Máy chủ cập nhật dữ liệu danh mục từ `site/manager-data.js` khi khởi động.
