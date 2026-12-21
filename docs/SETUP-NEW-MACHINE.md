# Cài AI Studio trên máy chạy thật

Hướng dẫn này dành cho máy chạy production thật: clone repo, cài công cụ, rồi mọi thao tác làm trong web console, không cần gõ lệnh.
Máy dev chỉ dùng để thử logic và chạy luồng demo tới bước **Check**. Luồng thật chạy ở máy này.

## 1. Cài một lần

| Cần | Ghi chú |
|---|---|
| **Windows 10/11** bật **Developer Mode** | Paperclip tạo symlink khi cài. Thiếu nó thì `pnpm install` lỗi. |
| **Node.js 24+** | https://nodejs.org. `npx` có sẵn kèm Node. pnpm được tải tự động. |
| **Git** | Cấu hình sẵn `user.name` / `user.email`. |
| **Unity Hub + đúng bản Editor** của game, ví dụ 6000.3.23f1 | Cài vào thư mục mặc định của Hub để console tự tìm thấy. Nếu không, đặt biến `UNITY_EDITOR`. |
| **CLI của các agent** | `npm i -g @openai/codex` (Codex) · `npm i -g @anthropic-ai/claude-code` (Claude) · `agy` (Antigravity, đi kèm ứng dụng Antigravity). Chỉ cần CLI của các account mà role đang dùng. |
| **Blender 4.x** (khi game có lane 3D hoặc animation) | Cài vào `C:\Program Files\Blender Foundation\…`, hoặc đặt biến `BLENDER`. Luôn chạy headless. |
| `uv` (tùy chọn) | Chỉ cần khi bật Blender MCP. Flow không cần đến nó. |

## 2. Lấy code và chạy

```
git clone https://github.com/nvanquyet/ai_studio.git
cd ai_studio
git checkout wip/studio-dispatcher-and-review
```

Bấm đúp **`start-studio.cmd`**:
1. Lần đầu nó tự cài các gói.
2. Bật Paperclip (cổng 3100, chạy ngầm) và **hub** (cổng 3200).
3. Mở http://127.0.0.1:3200/studio/

Lần đầu vào, tạo tài khoản owner. Chạy local thì để trống mật khẩu cũng được.

> Giao diện đã build sẵn và được commit (`packages/core/src/console/web-app`), nên không cần build. Chỉ khi sửa `packages/console-ui` mới chạy `pnpm ui:build`.

## 3. Tạo game (trong hub)

Bấm **Games › + Create game**:
1. **ROOT folder**: bấm **Browse…** và chọn một thư mục trống, hoặc chưa có.
2. **Unity**:
   - Chọn version (chỉ liệt kê các bản đã cài).
   - Tick các package từ registry của Unity.
   - Thêm package riêng (.unitypackage hoặc .tgz) bằng cách kéo thả vào ô, hoặc **Browse…** rồi chọn một hay nhiều file.
3. **Master Prompt**: gõ vào khung text.
4. **GDD**: kéo thả hoặc Browse một file PDF, Word (.docx) hoặc Markdown. Console đọc ra text, hiện bản xem trước và kiểm tra đủ các mục bắt buộc ngay lúc đó.
5. **MCP**: không bắt buộc, mặc định để tắt. Flow chạy headless và không cần MCP.
6. **Create game**: tạo cây ROOT `{Project, Modeling, UI-UX, Screenshots, Reports, .studio}`, repo Project và commit đầu tiên. Game được cấp một **cổng riêng**, bắt đầu từ 3201.

Mỗi game có **console riêng**. Bấm **Open console** ở hub; nếu console đó chưa chạy thì hub tự bật. Hoặc bấm đúp `ROOT\.studio\start.cmd`. Nhiều game chạy song song được, mỗi game trên cổng của nó.

## 4. Đăng nhập account và chọn model (console của game › Team & accounts)

- **Sign in**:
  - Mở một cửa sổ đăng nhập bằng CLI chính chủ của account đó (codex, claude hoặc agy).
  - Xong bước đăng nhập trên trình duyệt thì console tự kiểm tra lại. Có thể bấm **Re-check sign-ins & models**.
- **+ Add account**:
  - Loại *Subscription*: thêm xong thì bấm Sign in.
  - Loại *API key*: dán key vào. Key được lưu trong Paperclip secret và không hiện lại.
  - CTO và cross-review **không được** dùng API key, vì hai role này chạy lâu và nhiều lượt.
- **Roles**:
  - Mỗi role chọn account và model. Danh sách model lấy **từ chính CLI**, không gõ cứng.
  - Chọn effort, kèm chỉ báo tốc độ/chất lượng (●●●○○).
  - Chọn fallback khi account hết quota.
  - Chọn khi nào role chạy: luôn luôn, từ phase N, hoặc tắt.
  - Bấm **Save**. Thay đổi áp dụng từ lượt chạy tiếp theo.
- **Quota**: mỗi account hiện cửa sổ 5 giờ / tuần (còn bao nhiêu %, khi nào reset), cùng token và chi phí trong tháng.

## 5. Setup › Check › Start (console của game)

| Bước | Nút | Việc diễn ra |
|---|---|---|
| 1 | (đã xong khi Create) | Cây thư mục và repo |
| 2 | **Create Unity project** | Unity chạy batch mode (không mở cửa sổ):<br>• tạo project<br>• cài package<br>• import các .unitypackage lần lượt từng file<br>• chạy EditMode test, rồi commit<br>Package thêm sau thì kéo vào đây, rồi bấm **Update Unity project**. |
| 3 | MCP | Tùy chọn. UnityMCP chỉ dùng được khi **bạn tự mở** Unity Editor. Studio không bao giờ mở Unity. |
| 4 | Brief & GDD | Sửa Master Prompt, hoặc thay file GDD. Mục nào còn thiếu sẽ được ghi tên. |
| 5 | **Run check** rồi **Start production** | Check kiểm tra: đường dẫn, git, Unity Editor và project, input, CLI và đăng nhập của mọi role đang bật, Paperclip. Start bị khóa tới khi không còn dòng FAIL. Mỗi dòng có gợi ý sửa, chỉ thẳng tới nút cần bấm. |

## 6. Theo dõi và điều khiển

| Trang | Xem / làm gì |
|---|---|
| **Overview** | Văn phòng studio trực tiếp: 2D, 2.5D, 3D. Bấm vào agent hoặc card để xem chi tiết. Phía trên là vị trí của game trong luồng Setup → Check → CTO lập kế hoạch → làm → QA → review → merge → milestone, và lý do nếu đang dừng. |
| **Production** | Start / Pause, chat với CTO, các thông báo chặn và activity. |
| **Planning** | **Board** theo trạng thái (Waiting, Ready, In progress, QA & review, Merged) hoặc **Dependencies** (đồ thị theo phase). Bấm một card để thấy:<br>• **nó chờ card nào**, và card đó đã merge chưa<br>• **merge xong thì mở khóa card nào**<br>• dữ liệu bàn giao: code, asset và docs của card trước nằm trong base branch<br>• agent nào làm, account nào, số lượt chạy, retry, số lần review FAIL, kết quả QA/review/CTO, chỉ đạo của CTO, lỗi gần nhất<br>**Điều khiển một card**:<br>• **Hold**: không chạy lượt mới cho tới khi **Release**<br>• **Take out of park**: card bị dừng vì lỗi lặp lại thì chạy lại, các bộ đếm về 0<br>• **Send via CTO**: gửi chỉ dẫn riêng cho card. CTO biến nó thành chỉ đạo cho card đó, kèm bộ lọc chi tiêu/publish. |
| **Agents** | Theo phòng ban, mỗi agent có:<br>• **đang làm gì**<br>• **25 lượt chạy gần nhất**, kèm lỗi<br>• **việc tiếp theo** của phòng, kèm card đó đang chờ gì |
| **Progress** | % từng phase; số card theo trạng thái của từng phòng ban; ước tính ngày xong; timeline với đường găng (★); tốc độ học được từ card đã xong; token và quota từng account. |
| **Tasks** | Từng card: các bước, diff, file, bằng chứng review. |
| **Reports** | Mọi báo cáo trong `ROOT/Reports`: setup, checks, plan, merge… |

Hub (cổng 3200) hiện tất cả game của máy: trạng thái, phase, số card merge/plan, đang làm gì, game đang chờ bước nào, và lý do auto-pause.

## 7. Luật an toàn (đã cài sẵn)

- Unity và Blender chỉ chạy headless:
  - Ảnh chụp: `tools/studio-unity.mjs shot` hoặc `playthrough`.
  - Render, turntable, export FBX/GLB: `tools/studio-blender.mjs`.
- Lỗi lặp lại 5 lần → game **auto-pause** và ghi rõ lý do.
- Một card lỗi 3 lần, hoặc review FAIL 2 lần → **park**.
- Hết quota → chuyển sang fallback.
- Không tự push. Không có auto-approve L2 mà thiếu CTO.
- `data/` (users, sessions, secrets) và `config/projects/*.yaml` của từng máy **không** nằm trong git.
- Thư mục chỉ đọc, ví dụ `002_Gem_Dig`, chỉ được gắn `access: read-only`.

## 8. Khi gặp lỗi

| Hiện tượng | Cách sửa |
|---|---|
| Check báo `codex CLI … install` | Cài CLI ở mục 1, rồi bấm **Re-check sign-ins & models**. |
| `Unity project created by the Editor … missing` | Setup › **Create Unity project**. Đọc log ngay trong trang, hoặc `ROOT/Reports/setup/`. |
| Model chỉ hiện danh sách cũ | Account chưa đăng nhập: CLI chỉ trả danh sách model khi đã đăng nhập. |
| `validate-config` báo INVALID vì `deck-of-fools.yaml` | Project cũ này cần `ROOT:ai-steam` trong `data/roots.yaml`. Không dùng thì bỏ qua. |
| Console cũ | Vẫn có ở `/studio/legacy/`, dành cho các project tạo trước bản layout. |

## Chưa kiểm chứng trên máy thật

`studio-unity.mjs` (create, setup, import, test, shot) và `studio-blender.mjs` viết theo API batch-mode chính thức, nhưng chưa chạy với Unity Editor hay Blender thật trong lần đổi này. Hãy chạy bước 2 trên một ROOT nháp trước.
