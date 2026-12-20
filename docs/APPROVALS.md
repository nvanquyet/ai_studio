# Quyết định của Client và CTO Agent

[Luồng dự án](CLIENT-FLOW.md) phân công trách nhiệm theo từng loại thay đổi.

- Agent thực hiện công việc trên worktree riêng và commit kết quả.
- Flow kiểm tra đường dẫn, mã bị cấm, dấu hiệu lộ thông tin bí mật và chạy lệnh QA của dự án. Independent Review đánh giá kết quả và bằng chứng.
- Với L2, CTO Agent đối chiếu thay đổi với Master Prompt và GDD. Bằng chứng lưu trong `state.json` của bản Flow. Khi commit, nhánh đích hoặc yêu cầu thay đổi, Flow đánh giá lại.
- Client quyết định việc chi tiền, dùng credit trả phí hoặc phát hành lên cửa hàng. Client có thể Pause bất kỳ lúc nào.

Màn hình Tasks hiển thị commit và kết quả kiểm tra. Các thẻ L2 từ phiên bản cũ không yêu cầu Client thao tác trong giao diện mới. Nếu chưa xác minh được nhánh hoặc thư mục làm việc còn thay đổi, Flow giữ nguyên dữ liệu và báo lý do.
