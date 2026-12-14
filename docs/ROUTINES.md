# Routine định kỳ (nhịp quản trị dự án)

Danh mục ở [config/routines.yaml](../config/routines.yaml); mỗi routine = một agent làm một việc theo lịch cron (múi giờ `Asia/Ho_Chi_Minh`), tạo thành **Paperclip routine** gắn với project và agent của đúng dự án đó.

| Routine | Agent | Lịch | Kết quả |
|---|---|---|---|
| Daily standup | Producer | hằng ngày 08:00 | `reports/standup/<ngày>.md` |
| Weekly CTO report | Chief of Staff (lean: Producer) | thứ Hai 09:00 | `reports/weekly/<tuần>.md`, risk register |
| Sprint review + retro | Producer | thứ Sáu 16:00 (tự bỏ qua nếu sprint chưa hết) | `reports/sprint/<id>.md` |
| Weekly security scan | Security Engineer | thứ Tư 10:00 | `reports/security/<ngày>.md`; High/Critical mở issue `security-high` |
| Weekly cost report | Finance Controller | thứ Hai 08:30 | `reports/finance/<tuần>.md`; >80% ngân sách mở issue `budget` |
| Weekly agent review | Agent Ops | thứ Sáu 11:00 | `reports/agents/<tuần>.md`; đổi/tuyển agent là L2 |
| Milestone review | Producer | thủ công | `reports/milestone/<id>.md`; go/no-go là quyết định của bạn |

Phòng không có trong profile của dự án thì routine tương ứng bị bỏ qua (hoặc dùng `fallback`). Mẫu báo cáo ở `docs/templates/` (standup, weekly-report, retro). Mọi routine kèm `standingRules`: chỉ báo cái đã kiểm chứng; việc cần CTO thì mở issue đúng nhãn, **không tự quyết**.

## Lệnh
```
pnpm seed-routines -- --project demo --dry-run   # xem sẽ tạo gì
pnpm seed-routines -- --project demo             # tạo (TẠM DỪNG mặc định) hoặc cập nhật theo yaml
pnpm seed-routines -- --project demo --enable    # tạo ở trạng thái chạy
```
Idempotent theo tiêu đề `[<project>] <tên>`. Chạy lại chỉ sửa mô tả/agent/lịch bị lệch, **không đổi trạng thái** (bật/tắt là quyền của bạn: tab Routines của console, hoặc Paperclip).

**Vì sao tạo ở trạng thái tạm dừng:** mỗi lần chạy là một lượt agent, tốn hạn mức gói thuê bao hoặc tiền API. Bật những cái bạn muốn. Nhớ: routine của dự án dùng tài khoản của dự án đó ([ACCOUNTS.md](ACCOUNTS.md)); tài khoản chưa đăng nhập thì run sẽ lỗi xác thực.

## Thêm routine
Thêm một mục vào `config/routines.yaml` (`id`, `title`, `department`, `role`, `cron` 5 trường, `prompt`), `pnpm validate-config`, rồi `pnpm seed-routines`. Test: `routines.test.ts`.

## Việc chạy trên máy, không phải agent
Backup mã hóa và xuất audit log là script của máy: `scripts/host-jobs.ps1` (`-SetPassphrase`, `-Run backup|audit`, `-Install` đăng ký Task Scheduler 02:00 / 02:30). Passphrase được bảo vệ bằng DPAPI, không nằm trong định nghĩa task. **Chưa cài task nào**: chạy `-Install` khi bạn muốn.
