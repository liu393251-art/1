# 农场游戏（免费云端版）

你现在拿到的是可免费部署的双站点项目：

- `game/`：玩家端
- `admin/`：开发者后台端

## 免费方案（推荐）

- 静态托管：Cloudflare Pages（免费）
- 云数据库与登录：Supabase（免费）

## 已固定邮箱

- 管理员邮箱：`3073891506@qq.com`
- 玩家邮箱：`3493834569@qq.com`

## 第一步：配置 Supabase

1. 在 Supabase 新建项目（免费）。
2. 打开 SQL Editor，执行：`supabase/schema.sql`。
3. 在 Authentication 开启 Email 登录（Magic Link / OTP）。
4. 在 Authentication URL 配置里设置：
   - Site URL：你的线上域名（例如 `https://xxx.pages.dev`）
   - Redirect URLs：至少包含
     - `https://你的域名/game/*`
     - `https://你的域名/admin/*`
5. 到 Project Settings -> API，复制：
   - Project URL
   - anon public key

## 第二步：填写云配置

编辑文件：`shared/cloud-config.js`

- `supabaseUrl` 填 Project URL
- `supabaseAnonKey` 填 anon key

## 第三步：免费部署

1. 把 `farm-project` 上传到 GitHub。
2. Cloudflare Pages -> Create project -> 连接 GitHub 仓库。
3. 构建设置：
   - Build command: 留空
   - Output directory: 留空（根目录静态站）
4. 部署后访问：
   - `https://你的域名/game/`（给玩家）
   - `https://你的域名/admin/`（你自己）

## 使用方式

- 玩家端：
  - 只能使用 `3493834569@qq.com` 登录。
  - 登录后自动云存档、跨设备同步。
  - 后台发币会自动到账并弹通知。

- 后台端：
  - 只能使用 `3073891506@qq.com` 登录。
  - 输入玩家ID + 金币/绿玉数量即可发放。

## 重要提示

- 玩家第一次登录后，后台才能查到该玩家ID。
- `player_id` 会在玩家端界面显示（可复制）。

