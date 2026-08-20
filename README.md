# Cloud Drive

一个部署在 Cloudflare Pages 上的私人云盘。前端、Pages Functions 和 R2 存储组成完整应用，不依赖单独的服务器或数据库。

> 适合个人使用或少量可信用户共享。它不是多租户网盘：所有管理员使用同一个登录密码。

## 功能

- 密码登录，连续失败 5 次后限制 15 分钟
- 文件夹的新建、重命名、移动、删除与恢复
- 文件上传、下载、拖拽上传；同名文件自动保存为 `文件名 (1).扩展名`
- 大于等于 64 MiB 的文件自动分片上传，支持暂停、继续、重试和取消
- 列表/网格视图、多选、批量移动和批量删除
- 全盘搜索、大目录分页（每批 200 项）和可恢复的大文件夹操作
- 图片、视频、音频、文本和 PDF 在线预览
- 回收站、恢复和永久删除
- 文件及文件夹分享，可设置密码、有效期，支持单独撤销或一键撤销全部
- 显示文件上传时间

## 工作方式

```text
浏览器
  └─ Cloudflare Pages
       ├─ 静态页面：index.html、share.html、static/
       ├─ Pages Functions：登录、文件操作、预览、分享
       ├─ R2 绑定 BUCKET：文件、分享记录和任务状态
       └─ Images 绑定 IMAGES：生成低流量网格缩略图
```

R2 存储桶不需要、也不应该开启公开访问。所有文件都通过 Pages Functions 进行鉴权后读写。系统数据保存在 R2 的 `_$system$/` 路径下，普通文件接口不会显示或修改这些对象。

## 项目结构

```text
.
├─ index.html                 登录和云盘主界面
├─ share.html                 公开分享页面
├─ _redirects                 将 /s/* 映射到无扩展名的分享页面
├─ static/                    前端 JavaScript 和 CSS
├─ functions/
│  ├─ _middleware.js          全站访问控制
│  ├─ _shared/                鉴权、R2、分享、回收站等公共逻辑
│  └─ api/                    Pages Functions API
├─ test/                      自动化测试
├─ .dev.vars.example          本地密钥示例
└─ wrangler.jsonc             Wrangler 本地开发配置
```

## 本地运行

本地运行使用 Wrangler 提供的本地 R2 模拟，不要求登录 Cloudflare，也不要求提前开通真实 R2。

### 1. 安装依赖

需要 Node.js 20 或更高版本。

```powershell
cd D:\Code\cloud-drive
npm install
```

### 2. 设置本地密钥

```powershell
Copy-Item .dev.vars.example .dev.vars
```

编辑 `.dev.vars`：

```dotenv
AUTH_PASSWORD="换成你的强登录密码"
SESSION_SECRET="换成独立的随机长字符串"
```

可用 Node.js 生成 32 字节随机字符串：

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

不要提交 `.dev.vars`。它已被 `.gitignore` 排除。

### 3. 启动

```powershell
npm run dev
```

打开 <http://localhost:8788>。本地文件保存在项目的 `.wrangler/` 目录中，删除该目录会清空本地模拟数据。

也可以临时通过命令行传入变量，但含特殊字符的密码容易被 PowerShell 解释，因此更推荐 `.dev.vars`。

### 4. 检查项目

```powershell
npm run check
npm test
```

## 部署到 Cloudflare

推荐使用 GitHub/GitLab 集成。每次推送到生产分支，Cloudflare Pages 会自动部署新版本。

### 准备条件

- 一个 Cloudflare 账号
- 一个 GitHub 或 GitLab 仓库
- 已在 Cloudflare 账号中开通 R2 订阅
- 一个私有 R2 存储桶

R2 提供免费用量，但首次使用仍需在 **Storage & databases → R2 → Overview** 完成订阅开通流程。是否要求添加付款方式以控制台实际提示为准。

### 第 1 步：把代码推送到 Git 仓库

确认以下内容没有被提交：

- `.dev.vars`
- `.env`
- `.wrangler/`
- `node_modules/`

然后将项目推送到 GitHub 或 GitLab。正式密码只在 Cloudflare 控制台中设置，不要写进仓库。

### 第 2 步：创建 R2 存储桶

1. 登录 Cloudflare Dashboard。
2. 打开 **Storage & databases → R2 → Overview**。
3. 选择 **Create bucket**。
4. 输入存储桶名称，例如 `my-cloud-drive`。
5. 选择合适的位置和 Standard 存储类型，然后创建。
6. 保持桶的公开访问关闭。

同一套云盘应长期绑定同一个桶；更换桶后，原来的文件不会自动迁移。

### 第 3 步：创建 Pages 项目

1. 打开 **Workers & Pages**。
2. 选择 **Create application → Pages → Connect to Git**。
3. 授权并选择代码仓库。
4. 使用以下构建设置：

| 设置 | 值 |
|---|---|
| Production branch | `main`，或你的默认分支 |
| Framework preset | `None` |
| Build command | 留空 |
| Build output directory | `.` |
| Root directory | 留空；如果仓库中还有别的项目，则填本项目所在子目录 |

5. 选择 **Save and Deploy**，等待首次部署完成。

首次部署完成后页面可能还不能登录或读写文件，这是因为密钥和 R2 绑定尚未配置。

### 第 4 步：添加生产密钥

进入 Pages 项目，打开 **Settings → Variables and Secrets → Add**，添加：

| 名称 | 用途 | 建议 |
|---|---|---|
| `AUTH_PASSWORD` | 云盘登录密码 | 使用唯一的强密码 |
| `SESSION_SECRET` | 签名登录和分享会话 | 使用独立生成的至少 32 字节随机值 |

两项都选择 **Encrypt**，不要保存成仓库里的普通变量。若控制台让你选择环境，至少添加到 **Production**；需要测试预览分支时，也添加到 **Preview**。

`SESSION_SECRET` 未设置时，程序会为兼容旧部署而回退使用 `AUTH_PASSWORD`，但正式环境不建议这样做。

### 第 5 步：绑定 R2

进入 **Settings → Bindings → Add → R2 bucket**：

- Variable name：`BUCKET`，必须完全一致并区分大小写
- R2 bucket：选择第 2 步创建的存储桶
- Environment：至少选择 Production；使用预览部署时也配置 Preview

保存后必须重新部署，绑定才会进入 Pages Functions。

### 第 5.5 步：启用缩略图优化

`wrangler.jsonc` 已声明名为 `IMAGES` 的 Cloudflare Images 绑定和缓存。如果 Dashboard 不会自动读取该绑定，请在 **Settings → Bindings** 中添加 Images 绑定，变量名使用 `IMAGES`，并在 **Images → Transformations** 启用图片转换。未配置时云盘其他功能仍可使用，网格会显示轻量占位图，不会下载完整原图。

### 第 6 步：重新部署并验收

在 **Deployments** 中找到最新部署，选择 **Retry deployment / Redeploy**。部署完成后打开 `https://你的项目.pages.dev`，依次检查：

1. 使用 `AUTH_PASSWORD` 登录。
2. 上传一个小文件并刷新页面，确认文件仍然存在且时间正确。
3. 打开预览并下载文件。
4. 创建分享链接，用无痕窗口验证密码和有效期。
5. 删除文件，再到回收站中恢复。

这些步骤都通过后，核心部署即完成。

### 第 7 步：绑定自己的域名（可选）

进入 Pages 项目的 **Custom domains**，选择 **Set up a custom domain** 并按提示设置 DNS。域名切换不会改变 R2 中的数据。

## 后续更新

修改代码、运行测试，然后推送到生产分支：

```powershell
npm run check
npm test
git add .
git commit -m "update cloud drive"
git push
```

Cloudflare 会自动构建和发布。Pages 的代码回滚不会回滚 R2 文件；文件数据和应用部署是相互独立的。

## 使用说明

- 点击上传按钮或拖入文件即可上传。
- 同名文件不会覆盖旧文件，而会自动增加数字后缀并提示实际保存名称。
- 普通删除会移入回收站；只有永久删除才会真正移除 R2 对象。
- 点击文件名可预览受支持的格式；Office 文档需要下载后用 Office/WPS 打开。
- 分享链接本身可公开访问，请为敏感分享设置密码和较短有效期，并在用完后撤销。
- 大目录搜索、移动、删除或恢复可能需要多次请求，页面会继续处理并显示状态。
- 分享和回收站列表使用分页，记录较多时可点击“加载更多”。
- 移动或重命名会同步现有分享路径；移入回收站会自动使相关分享失效。

## 安全与数据建议

- 不要开启 R2 公共访问，也不要把 R2 API 密钥放进前端代码。
- `AUTH_PASSWORD` 和 `SESSION_SECRET` 必须是不同值；更换 `SESSION_SECRET` 会让现有登录和分享会话失效。
- 当前是单密码、单管理员模型，不提供用户账号、权限分组或审计日志。
- 登录限流记录保存在 R2，可在多实例下共同生效，但它不能替代 Cloudflare WAF 或 Access。
- 回收站不是备份。误点永久删除、桶被删除或账号异常时仍可能丢失数据；重要文件应另做离线备份。
- 不要随意给该桶设置自动删除的 R2 生命周期规则，否则可能删除云盘或回收站中的对象。

## 容量、配额与费用

实际免费额度和限制可能变化，请以 Cloudflare 当前页面为准：

- [R2 Pricing](https://developers.cloudflare.com/r2/pricing/)
- [Pages Functions Pricing](https://developers.cloudflare.com/pages/functions/pricing/)
- [Pages Limits](https://developers.cloudflare.com/pages/platform/limits/)
- [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)

R2 不收公网出口流量费，但存储、读取和写入操作超过免费额度后会计费。大文件分片上传会产生多次写操作。

## 常见问题

### 页面能打开，但上传或文件列表报错

检查 Pages 项目的 R2 绑定名称是否严格为 `BUCKET`，绑定的桶是否存在，并确认修改绑定后已经重新部署。

### 登录一直提示密码错误

确认 `AUTH_PASSWORD` 是加密 Secret、配置在当前环境，并已重新部署。连续输错 5 次会限制 15 分钟。

### 部署设置在控制台里无法编辑

如果 `wrangler.jsonc` 中加入了 `pages_build_output_dir`，Cloudflare 会把 Wrangler 文件作为 Pages 线上配置的唯一来源。本项目默认不声明该字段，让线上密钥和 R2 绑定由 Dashboard 管理。

### 分享链接打不开

确认 URL 形如 `/s/分享ID`，并检查分享是否已过期、被撤销或密码错误。项目根目录中的 `_redirects` 必须随代码一起部署。

### Word 或 Excel 为什么不能在线预览

浏览器不能直接渲染这些格式，本项目目前会提示下载。这不是上传失败。

## Cloudflare 官方文档

- [Pages Git integration](https://developers.cloudflare.com/pages/get-started/git-integration/)
- [Pages Functions bindings](https://developers.cloudflare.com/pages/functions/bindings/)
- [Pages Wrangler configuration](https://developers.cloudflare.com/pages/functions/wrangler-configuration/)
- [R2 get started](https://developers.cloudflare.com/r2/get-started/)
- [Cloudflare Images Workers binding](https://developers.cloudflare.com/images/optimization/binding/)
