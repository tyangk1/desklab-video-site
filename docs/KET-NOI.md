# Kết nối Facebook và TikTok cho trang quản lý video

Địa chỉ trang: https://desklab-video.yan.io.vn
Các link dưới đây sẽ dùng khi điền form (trang /privacy và /terms có sau lượt V2):

| Mục | Giá trị |
|---|---|
| Website | https://desklab-video.yan.io.vn |
| Chính sách riêng tư | https://desklab-video.yan.io.vn/privacy |
| Điều khoản | https://desklab-video.yan.io.vn/terms |
| Redirect Facebook | https://desklab-video.yan.io.vn/api/connect/facebook/callback |
| Redirect TikTok | https://desklab-video.yan.io.vn/api/connect/tiktok/callback |
| URL prefix TikTok cần xác minh | https://desklab-video.yan.io.vn/media/ |

Khóa bí mật (App Secret, Client Secret) anh tự dán vào Coolify, không gửi qua chat:
Coolify → Landing Lab → desklab-video → Environment Variables.

## A. Facebook (làm trước, nhanh nhất)

1. **Tạo Page** (bằng Facebook cá nhân của anh): https://www.facebook.com/pages/create
   - Tên gợi ý: "DeskLab – Excel tình huống thực tế". Hạng mục: Giáo dục / Trang web giáo dục.
2. **Tài khoản nhà phát triển**: https://developers.facebook.com → "Bắt đầu" → xác minh (số điện thoại/email).
3. **Tạo app**: https://developers.facebook.com/apps → Create app
   - Use case: chọn mục quản lý Page (Pages / "Manage everything on your Page").
   - Tên app: "DeskLab Video Manager". Không cần gắn Business portfolio nếu không bắt buộc.
4. **Trong app**:
   - App settings → Basic: App domains `desklab-video.yan.io.vn`, Privacy policy URL và Terms URL như bảng trên.
   - Facebook Login (for Business) → Settings → Valid OAuth Redirect URIs: dán Redirect Facebook ở bảng trên.
   - Permissions cần: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `read_insights` (Codex sẽ xác nhận lại danh sách cuối cùng theo tài liệu Meta). App ở chế độ Development thì admin dùng được, không cần Meta duyệt.
5. **Đưa khóa vào Coolify**: `META_APP_ID` = App ID, `META_APP_SECRET` = App Secret (App settings → Basic → Show).
6. Sau khi em deploy bản V2: vào trang quản lý → tab Kết nối → "Kết nối Facebook" → chọn Page DeskLab.

## B. TikTok

1. **Tạo kênh** trong app TikTok trên điện thoại (tên kênh, ảnh đại diện, bio có link desklab.yan.io.vn).
2. **Tài khoản nhà phát triển**: https://developers.tiktok.com → Log in bằng chính tài khoản TikTok đó.
3. **Tạo app**: Manage apps → Connect an app (Create)
   - Tên: "DeskLab Video Manager", icon (em xuất sẵn được), hạng mục Education, mô tả ngắn: "Personal tool to track and upload my own DeskLab short videos."
   - Platform: Web, Website URL, Terms URL, Privacy URL như bảng trên.
4. **Products**: thêm **Login Kit** (Redirect URI TikTok ở bảng trên) và **Content Posting API** (bật chế độ upload/nháp). Scopes: `user.info.basic`, `video.list`, `video.upload`.
5. **Xác minh URL prefix** `https://desklab-video.yan.io.vn/media/`: TikTok cho tải một tệp xác minh → anh gửi em tên tệp và nội dung (không phải bí mật) → em đặt lên trang.
6. **Sandbox**: tạo Sandbox, thêm tài khoản TikTok của anh làm "target user" để thử ngay trước khi TikTok duyệt.
7. **Đưa khóa vào Coolify**: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`.
8. Khi chạy ổn trong Sandbox: Submit for review. Trước khi được duyệt, video gửi qua API chỉ ở chế độ riêng tư/nháp.
