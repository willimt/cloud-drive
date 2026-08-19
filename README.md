# 我的云盘（Cloudflare Pages + R2）

一个自建的个人云盘：**只有你知道密码才能访问**，支持文件夹、上传/下载、在线预览，以及**带密码/有效期、可随时撤销**的分享链接。全部跑在 Cloudflare 免费额度内。

## 功能

- 🔐 **密码登录**：所有操作（查看、下载、上传）都需登录，陌生人拿到网址也看不到内容
- 📁 文件夹目录树：新建 / 重命名 / 移动 / 删除（删除文件夹会连同内容一起删）
- ⬆️ 上传：拖拽或按钮，大文件（>64MB）自动分片直传 R2
- 👁️ 在线预览：图片、视频、音频、文本、PDF；Word/Excel 暂不支持在线预览（会提示下载）
- 🔗 **分享链接**：可设密码、可设有效期（1/7/30 天或永久）、随时撤销；文件夹可整目录分享
- 💾 存储：Cloudflare R2（10GB 免费，**无出口流量费**）

## 架构

```
浏览器 ──▶ Cloudflare Pages（静态前端 + Functions）
                │
                ├── /api/*  Functions（鉴权、列表、上传、分享）
                │        │
                │        └── R2 存储桶（BUCKET 绑定）
                └── /s/{id}  公开分享页
```

- 无需数据库：登录会话用 HMAC 签名的无状态 Cookie，分享记录直接存 R2 的 `_$system$/shares/` 目录。
- R2 桶**不需要开启公开访问**，所有读写都走鉴权后的 Functions，更安全。

## 目录结构

```
index.html            登录 + 主界面
share.html            公开分享页
_redirects            /s/* → share.html
static/               前端 JS/CSS
functions/api/        后端接口
functions/_shared/    共享工具（令牌、存储、分享）
```

## 部署（推荐：Cloudflare Pages 控制台 + GitHub）

### 1. 准备

- 一个 Cloudflare 账号（免费）
- 已开通 R2（Cloudflare 后台 → R2 首次进入会引导开通，需绑定信用卡用于超量计费，免费额度内不扣费）
- 新建一个 R2 存储桶，记下名字（如 `my-drive`）

### 2. 上传代码到 GitHub

把本项目整个目录推到一个 GitHub 仓库（可先 fork / 新建仓库后上传）。

### 3. 创建 Pages 项目

1. Cloudflare 后台 → **Workers & Pages → Create → Pages → Connect to Git**
2. 选择你的仓库
3. 构建设置：Framework preset 选 **None**，构建命令**留空**，输出目录保持默认即可
4. 点「Save and Deploy」完成首次部署（首次部署完成即可访问，只是还没配密码和存储）

### 4. 配置环境变量

项目 → **Settings → Environment Variables → Add variable**：

| 变量名 | 值 |
|---|---|
| `AUTH_PASSWORD` | 你的访问密码（登录用，请设强密码） |

### 5. 绑定 R2 存储桶

项目 → **Settings → Bindings → Add → R2 bucket**：

- 变量名填：`BUCKET`
- 选择你在第 1 步建的桶

### 6. 重新部署

**Deployments → 右上角 ⋮ → Retry deployment / Redeploy**，让配置生效。完成后打开分配的 `xxx.pages.dev` 域名，输入密码即可使用。

> 建议后续在 **Custom domains** 里绑定自己的域名。

## 本地调试（可选）

```bash
npx wrangler pages dev . --r2 BUCKET --binding AUTH_PASSWORD=你的密码
```

浏览器打开 http://localhost:8788 即可。注意：`--r2 BUCKET` 表示绑定名为 `BUCKET` 的桶，本地调试时 R2 桶需命名为 `BUCKET`；正式部署用控制台绑定，桶名可随意。

## 使用说明

1. **登录**：打开网址 → 输入 `AUTH_PASSWORD` 设置的密码。
2. **上传**：点「上传」或直接把文件拖进页面。
3. **文件操作**：右键文件/文件夹 → 打开、下载、重命名、移动、分享、删除。
4. **分享**：右键 → 分享 → 可选设密码和有效期 → 生成链接，把 `xxx.pages.dev/s/链接ID` 发给对方。对方若有密码需输入；文件夹分享可在线浏览；在「我的分享」里可随时撤销。
5. **预览**：点文件名即可在线预览图片/视频/音频/文本/PDF。

## 常见问题

- **上传失败？** 检查 R2 桶是否已绑定（变量名必须为 `BUCKET`）、是否已重新部署。
- **登录一直提示密码错误？** 确认 `AUTH_PASSWORD` 已添加且已重新部署。
- **Word/Excel 不能在线预览？** 浏览器本身不支持在线渲染 Office 文档，属正常现象；可下载后用本机 Office/WPS 打开。需要在线预览可后续接第三方转换服务。
- **分享链接失效？** 可能已过期、被撤销，或密码输错。

## 安全说明

- 登录会话与分享会话均为服务端签名令牌，口令只存环境变量、分享密码只存 PBKDF2 哈希。
- 整个站点未登录时返回登录页，文件列表与下载接口都校验登录态，陌生人无法枚举文件。
- 分享链接默认公开可达（靠链接 ID + 可选密码），请勿分享敏感内容。
