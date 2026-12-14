# Edge Add-ons — nội dung đăng

Gói: `corepack pnpm zip` → `.output/pixmeter-<version>.zip` (dùng chung cho Edge Add-ons và Chrome Web Store).

Ảnh:
- Logo store: `docs/store/logo-300.png` (300×300).
- Small promotional tile: `docs/store/tile-440x280.png`.
- Large promotional tile: `docs/store/tile-1400x560.png`.
- Screenshots: chụp tay, 1280×800 hoặc 640×480, 1–10 ảnh.

Category: **Developer tools**. Privacy policy URL: link công khai tới `docs/privacy-policy.md`.

---

## English

**Name:** Pixmeter — The All-in-One Toolkit for Web Inspection and Design

**Short description:** Hover any element to see how it's built, from size and spacing to styles and colors, then fine-tune it right on the page.

**Description:**

Pixmeter puts a full inspection and design toolkit on any web page. No DevTools digging, just hover, measure and tweak.

Inspect
• Hover to see size, padding, margin, font, colors and contrast
• Distances between elements, X-Ray outlines, find elements by selector or text
• Side panel with box model, matched CSS rules, ::before / ::after, fonts, colors, assets and page info
• Compare an element with the same element in another tab (local vs production) and see only what differs

Measure and align
• Rulers with draggable guides, measure tool, layout grid overlay
• Overlay a design image with difference, onion skin and before/after split

Edit live
• Change CSS and text right on the page, force :hover / :focus states
• Edit CSS variables and watch the whole page update
• Copy all changes as CSS, Tailwind classes or a ready-to-paste AI prompt

Check quality
• Accessibility audit, WCAG contrast fixes, color-blindness simulation, tab focus order
• Core Web Vitals: LCP, CLS and INP shown on the page

Responsive and capture
• Preview several device sizes side by side, with synced scroll
• Screenshots of the view, an area or an element, with a markup editor

For AI agents
• Optional local MCP server lets coding agents (Claude Code, Cursor…) inspect, edit and capture the page you are on
• Agents can click, type, press keys and scroll to test your page like a user
• If you allow it in the settings, the agent can turn Pixmeter on in a tab by itself

Keyboard first: Ctrl+Shift+F turns Pixmeter on, number keys 1–0 switch tools, Ctrl+K searches every command.

Private by design: no tracking, no account, nothing leaves your browser.

---

## Tiếng Việt

**Tên:** Pixmeter — Bộ công cụ tất cả trong một để kiểm tra và thiết kế web

**Mô tả ngắn:** Rê chuột lên một phần tử để thấy nó được dựng ra sao, từ kích thước, khoảng cách đến style và màu, rồi chỉnh ngay trên trang.

**Mô tả:**

Pixmeter mang cả bộ công cụ kiểm tra và thiết kế lên mọi trang web. Không cần lục DevTools, chỉ cần rê chuột, đo và chỉnh.

Kiểm tra
• Rê chuột để xem kích thước, padding, margin, font, màu và độ tương phản
• Khoảng cách giữa các phần tử, X-Ray, tìm phần tử theo selector hoặc nội dung
• Side panel với box model, rule CSS khớp, ::before / ::after, font, màu, tài nguyên và thông tin trang
• So một phần tử với chính nó ở tab khác (local với production) và chỉ xem chỗ khác nhau

Đo và căn chỉnh
• Thước kèm đường gióng kéo được, công cụ đo, lưới layout
• Chồng ảnh thiết kế lên trang với chế độ difference, onion skin và thanh so trước/sau

Chỉnh trực tiếp
• Sửa CSS và chữ ngay trên trang, ép trạng thái :hover / :focus
• Sửa biến CSS và thấy cả trang đổi theo
• Copy toàn bộ thay đổi dạng CSS, class Tailwind hoặc prompt dán thẳng cho AI

Kiểm tra chất lượng
• Audit trợ năng, gợi ý màu đạt WCAG, mô phỏng mù màu, thứ tự focus bằng Tab
• Core Web Vitals: LCP, CLS và INP hiện ngay trên trang

Responsive và chụp ảnh
• Xem nhiều kích thước thiết bị cạnh nhau, cuộn đồng bộ
• Chụp màn hình khung nhìn, một vùng hoặc một phần tử, kèm trình vẽ chú thích

Cho AI agent
• MCP server chạy trên máy (tuỳ chọn) cho phép agent lập trình (Claude Code, Cursor…) kiểm tra, sửa và chụp trang bạn đang mở
• Agent có thể click, gõ phím và cuộn trang để thử trang như người dùng thật
• Nếu bạn cho phép trong cài đặt, agent tự bật Pixmeter trên tab cần dùng

Ưu tiên bàn phím: Ctrl+Shift+F bật Pixmeter, phím số 1–0 chuyển công cụ, Ctrl+K tìm mọi lệnh.

Riêng tư: không theo dõi, không tài khoản, không dữ liệu nào rời khỏi trình duyệt.

---

## Ghi chú cho người kiểm duyệt (Notes for certification)

No account or credentials are needed.

How to test: open any web page, click the Pixmeter toolbar icon (or press Ctrl+Shift+F). A dock appears at the bottom of the page. Press 1 for the inspector and hover elements to see size, spacing, fonts and colors; click an element to select it. Press 0 to open the side panel (box model, CSS rules, ::before / ::after, "Compare with another tab"). Other tools are on the dock and in Ctrl+K.

Pixmeter has no content scripts in the manifest; it is injected with scripting.executeScript only when the user clicks the toolbar icon or the context menu entry on a tab.

Changes in 1.4.0: the debugger permission has been removed, together with the full-page screenshot that used it. New: a pseudo-element section and a "compare with another tab" section in the side panel.

AI-agent connection (MCP): optional and off by default. It only connects to a server on 127.0.0.1 that the user starts on their own machine (npm package @pixmeter/mcp-server), authenticated with a pairing token and the extension origin. The alarms permission only retries this local connection while the service worker is suspended. A settings switch, off by default, lets the agent turn Pixmeter on in a tab; turning it on requests the optional <all_urls> host permission at that moment. The extension can be fully tested without the MCP server.

No remote code, no analytics, no data leaves the browser.