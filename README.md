# gopeed-extension-pikpak

[Gopeed](https://gopeed.com) 的 PikPak 分享解析扩展。把 `https://mypikpak.com/s/<share_id>[/<parent_id>]` 形式的分享链接喂给 Gopeed，自动列出所有文件并解析直链下载。

> **视频可匿名下载；zip 等其他文件需要登录并转存。** PikPak 对分享里的非视频文件不给直链（网页端的“下载”按钮也只是引导你先转存）。登录后，扩展会把这些文件**转存到你自己的 PikPak 网盘**，再取网盘里的下载地址。
>
> - 转存会占用你的网盘空间；免费账号每天的转存次数有限
> - 同一分享里转存过的文件会记住，重复解析不会再次转存（除非你把网盘里那份删了）

> **先选文件，再取链接（v1.2.0）。** 解析时只列出文件名和大小，勾选列表在 Gopeed 界面的 60 秒超时之前出现；
> 开始下载时才为**勾选的文件**取直链，登录时也只把**勾选的文件**转存到网盘，没勾选的文件不占网盘空间和转存次数。
> 创建任务时请保持“直接下载”不勾选，才能看到勾选列表。

## 功能

- 大型分享两阶段解析：先列出文件，开始下载时仅为选中的文件取直链/转存
- 请求超时、网络与临时 HTTP 错误重试，支持 Retry-After
- Gopeed 2.0 下载遇到 PikPak 签名地址失效（401/403）时，自动重新获取地址并继续一次；不重试 Range 错误、流量额度或限流错误
- 匿名视频流通过 Range 大小探测识别明显短于原文件的预览片段；探测不支持时不阻断原下载
- 可选在下载完成后保留转存副本、移入回收站或永久删除本扩展转存副本（默认保留）
- 账号内已有文件时跳过重复转存，直接获取原文件下载地址

- 识别 `mypikpak.com` / `mypikpak.net` 上的分享链接
- 自动算 captcha_sign；视频无需账号
- 可选登录（账号密码 / refresh_token），登录态缓存在扩展存储里，过期自动刷新
- 登录后自动转存非视频文件到自己网盘再下载
- 递归遍历子目录 + 自动翻页
- 单文件 / 多文件 / 嵌套目录都保留原始结构
- 支持密码型分享（在扩展设置里填密码）
- 视频可选转码地址（清晰度低但更稳）
- 可选禁用媒体播放链接：优先使用原始下载直链；分享没有原始直链时，登录后转存并使用个人网盘 FETCH 地址，避免把播放/转码流当作原文件

## 安装

### 通过 Gopeed Scheme（推荐）

打开下面这个链接（桌面端 Gopeed 已运行时）：

```
gopeed://install/https%3A%2F%2Fgithub.com%2FTeamBreakerr%2Fgopeed-extension-pikpak
```

或在 Gopeed 扩展页粘贴：`https://github.com/TeamBreakerr/gopeed-extension-pikpak`

### 本地开发模式

1. 在 Gopeed 扩展页连续点击安装按钮 5 次开启开发者模式
2. 点目录选择按钮，选中本仓库目录
3. 创建任务时贴 PikPak 分享链接即可

### 命令行调试

不进 Gopeed 也能跑：`test/cli.js` 用 Node 模拟 Gopeed 运行时，设置项走环境变量（`PIKPAK_USERNAME` / `PIKPAK_PASSWORD` / `PIKPAK_REFRESH_TOKEN` / `PIKPAK_SHARE_PWD` 等），扩展存储落在 `test/.storage.json`。

```bash
node test/cli.js https://mypikpak.com/s/<share_id>
```

离线单元测试（不联网）：`node --test tests/*.test.cjs`

## 设置项

| 设置 | 默认 | 说明 |
|---|---|---|
| `api_host` | `api-drive.mypikpak.com` | PikPak API 域名。某些规则集（如 ChinaMax）会把 `.net` 误判为中国域名走直连，默认用 `.com` 命中率更高 |
| `user_host` | `user.mypikpak.com` | captcha/init 域名 |
| `use_transcoding` | 关闭 | 视频文件是否优先用转码地址 |
| `disable_media_link` | 关闭 | 禁用媒体播放链接，优先原始下载地址；开启时优先级高于转码选项，无原始直链则需要登录并转存获取 FETCH 地址 |
| `share_pwd` | 空 | 密码分享时填这里 |
| `username` / `password` | 空 | PikPak 账号密码。若登录被要求人机验证（扩展里无法完成），改用 `refresh_token` |
| `refresh_token` | 空 | 从网页端取得的 refresh_token，见下文 |
| `cleanup_after_download` | 保留 | 默认保留；可选移入回收站或永久删除本扩展转存副本，不会处理分享源文件或账号原有文件 |

注意：Gopeed 设置项是明文保存的。

## 获取 refresh_token

1. 用浏览器**无痕窗口**打开 <https://mypikpak.com/drive> 并登录
2. F12 打开控制台，执行：
   ```js
   JSON.parse(localStorage.getItem("credentials_YUMx5nI8ZU8Ap8pm")).refresh_token
   ```
3. 把输出的字符串填进扩展设置的 `refresh_token`
4. **直接关闭无痕窗口，不要点退出登录**（退出会吊销这个 token）

refresh_token 每次刷新都会轮换，扩展会把新值存在自己的存储里；设置里的值只在你粘贴新 token 时生效。如果提示 refresh_token 已失效，重复上面的步骤即可。

## 网络要求

PikPak 对 IDC IP 段（DigitalOcean/AWS/各类云厂商）有屏蔽。如果直连返回 `share_status: PROHIBITED`，需要给 `mypikpak.com` 配住宅出口的代理（HK/JP/SG 一般可用）：

- **Surge / Quantumult X / Clash** 加分流：
  ```
  DOMAIN-SUFFIX,mypikpak.com,你的代理节点
  DOMAIN-SUFFIX,mypikpak.net,你的代理节点
  ```
- **Gopeed Docker** 容器需要把 HTTP 代理填到 Gopeed 全局设置里（容器流量不会自动走宿主机的系统代理），或在容器层面用 `HTTP_PROXY` 环境变量。

## 实现原理

### 原始下载链接与媒体链接

新增的 `disable_media_link` 默认关闭，不改变旧版本行为。开启后扩展不再把分享接口返回的 `medias[].link` 当作下载地址；如果分享接口直接提供 `web_content_link`，仍直接使用。没有原始直链时，必须登录并通过现有转存流程取得个人网盘文件，再使用 `usage=FETCH` 请求原始下载地址。此设置优先于“使用转码地址”。匿名分享没有原始直链时会明确提示需要登录，不会退回媒体播放流。

该选项参考 AList / OpenList 的 PikPak“禁用媒体链接”实现思路：通过 FETCH 获取下载链接，而不是使用媒体播放地址。它能规避部分转码/播放链路导致的文件大小或响应异常，但不能修复 Gopeed 下载器本身对所有 HTTP Range / Content-Range 响应的处理问题。

### 视频预览检测与转存清理

部分匿名视频分享返回的播放流可能只是短预览，而不是完整原文件。扩展会在开始下载时发送 `Range: bytes=0-0`，仅当 CDN 明确返回有效的 `206 Content-Range` 且总大小小于分享列表原始大小时判定为预览片段。探测失败或 CDN 不支持 Range 时保留原下载路径；检测到短预览后，匿名模式会明确提示，登录模式则尝试从自己的网盘获取完整文件。

`cleanup_after_download` 默认保留转存副本。选择“移入回收站”时，仅在下载成功后将本扩展通过转存创建的网盘副本移入回收站；选择“永久删除”时则调用 PikPak 永久删除接口，删除后不可恢复。两种模式都只处理扩展自身记录的转存副本，不会处理分享源文件或账号原有文件。清理失败不会使已完成的下载失败；清理成功后再次下载可能需要重新转存。

### 大型分享与网络错误（PR #1）

新建任务时只读取目录、文件名和大小，不再提前获取全部文件的下载地址。Gopeed 1.9.3 桌面界面的接收超时为 60 秒；旧版在文件选择前请求数百次直链容易超时。选中文件并开始下载后，通过 `onStart` 为每个选中的文件获取直链；恢复下载时重新获取，避免复用过期地址。新建任务时不要勾选“直接下载”，否则会绕过扩展的文件选择解析。

网络错误、30 秒请求超时、HTTP 408/429/5xx 会自动重试，每个请求最多尝试 5 次，重试间隔为 1、2、4、8 秒。服务器的 `Retry-After` 会被遵守；超过 60 秒则提示稍后再试。密码错误、其他 HTTP 错误等不会盲目重试。

### 下载地址过期自动刷新（Gopeed 2.0）

Gopeed 2.0 的 `onError` 事件会识别 PikPak 下载任务的签名地址失效错误（HTTP 401/403、明确的签名过期错误），并沿用当前文件的分享信息、登录态、转存缓存、媒体链接设置及 FETCH 规则重新获取下载地址。获取到不同的新地址后，更新当前任务并继续下载；每个任务最多自动刷新一次，避免无限重试。

此恢复只针对下载地址失效，不会把 `Content-Range` 不匹配、网络超时、HTTP 416、429、5xx 或账号流量额度问题误判为 URL 过期。若新地址仍然不可用，任务保持失败并记录原因，不会循环请求。该功能依赖 Gopeed 2.0 的 `task.meta.req.setUrl()`、`putLabel()` 和 `task.continue()` API。

特别大的目录或持续网络故障仍可能使目录列举超过界面等待时间。只有完整列举成功才返回文件列表，列举失败会明确报告。下载地址解析失败时保留不可下载的 `.invalid` 占位地址，避免误下载分享网页或复用旧地址。此修复可缓解短暂连接故障，但不能绕过持续的网络阻断或分享访问限制。转码模式下实际下载大小可能与原文件元数据不同。

开发验证：`node --test tests/*.test.cjs`（离线测试，不访问网络）。

参考 [alist 的 pikpak_share 驱动](https://github.com/alist-org/alist/tree/main/drivers/pikpak_share)，移植成纯 JS 在 Gopeed 的 goja 运行时里跑：

```
parseShareUrl(URL)
       │
       ▼
captcha/init  (POST user.mypikpak.com)
  body: { captcha_sign = md5_chain(client_id+ver+pkg+device_id+ts, salts...) }
       │  → captcha_token
       ▼
(可选) 登录  POST user.mypikpak.com/v1/auth/signin 或 /v1/auth/token
       │  → access_token（缓存在 gopeed.storage，之后请求带 Authorization）
       ▼
share/detail  (GET api-drive.mypikpak.com)
  query: { share_id, parent_id, pass_code_token, page_token, ... }
       │  → 递归子目录 + 翻页
       ▼
share/file_info (GET api-drive.mypikpak.com)
  query: { share_id, file_id, pass_code_token }
       │  → medias[].link（仅视频有）
       ▼
(登录时，对没有链接的文件) share/restore → tasks/{id} 轮询 → files/{own_id}?usage=FETCH
       │  → web_content_link
       ▼
ctx.res = { name, files: [{ name, path, size, req: { url, extra.header } }] }
```

## License

MIT

## 致谢

- [alist](https://github.com/alist-org/alist) — PikPak 分享 API 与签名算法
- [Gopeed](https://gopeed.com) — 优秀的开源下载器和扩展生态
- [Joseph Myers' MD5](https://www.myersdaily.org/joseph/javascript/md5-text.html) — goja 运行时下的 MD5 实现
