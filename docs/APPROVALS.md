# Thẻ duyệt CTO (L2)

Quyết định lớn không tự chạy: nó thành một **thẻ** chờ bạn. Thẻ là một *approval* của Paperclip (type `request_board_approval`) gắn với issue.

## Luồng
```
worker xong -> review chéo -> QA -> pnpm merge --project X --issue AIG-n --apply
   |-- L0/L1: gate tự merge
   `-- L2 (đường dẫn/nhãn trong approval-rules.yaml, hoặc Security High/Critical):
         1. gate tạo THẺ (nếu chưa có) và dừng, exit code 3
         2. thẻ hiện ở Studio Console (Graph + cột "Waiting for you") và trong Paperclip
         3. bạn Approve / Send back
         4. chạy lại cùng lệnh merge -> gate thấy thẻ đã duyệt -> merge
```
Send back (reject): gate chặn (`blocked`); worker sửa; bản sửa có dấu vân tay mới -> thẻ mới.

## Thẻ gắn với đúng bản thay đổi
Thẻ chứa `changeDigest` = SHA-256 của danh sách file + diff + nội dung file mới. **Duyệt bản 1 không cho bản 2 qua**: sau khi sửa, digest đổi, thẻ cũ bị bỏ qua, thẻ pending cũ tự **hủy** và một thẻ mới được tạo. (Code: `gate/cto.ts` `changeDigest`, `ctoStateFor`; `gate/ctoFlow.ts` `advanceCtoCard`; test `cto.test.ts`, `ctoFlow.test.ts`.)

## Nội dung thẻ
Tiêu đề, vì sao là L2 (lý do từ classifier), kết quả QA và review chéo, danh sách file, tóm tắt. Phần tóm tắt hiện do code dựng (`buildCtoRequest`); Chief of Staff có thể bổ sung bình luận vào approval (`POST /approvals/:id/comments`) -- chưa nối tự động.

## Các lệnh
```
pnpm merge -- --project demo --issue AIG-3              # chạy thử: in verdict, không ghi gì
pnpm merge -- --project demo --issue AIG-3 --apply      # L2: tạo thẻ; sau khi duyệt: merge
pnpm merge -- --project demo --issue AIG-3 --cto-approved  # CTO tự xác nhận (L2 không gắn từ đầu), không qua thẻ
```
Mã thoát: 0 merge/cho phép, 3 chờ CTO, 4 bị chặn, 2 sai cách dùng.

## Thẻ khác của Paperclip
Thẻ không do studio tạo (tuyển agent, vượt ngân sách...) cũng hiện trên Graph; Approve/Send back gọi cùng API. Riêng thẻ `studio-l2-merge` có thêm QA/review/file.

## Việc tồn đọng
- Thông báo (toast/email) khi có thẻ mới: chưa làm; tab console đổi tiêu đề `(n) AI Studio Console` khi có thẻ.
- Bình luận tự động của Chief of Staff lên thẻ.
