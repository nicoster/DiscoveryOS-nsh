# nsh 点赞/表情回应服务：交接文档

日期：2026-11-22。这份文档交给接手的人，内容包括设计思路、已经部署的资源、代码结构、当前阻塞点和待办事项。

## 1. 目标

nsh 是一个 4d4y（Discuz 7.2 论坛）的第三方客户端。论坛本身没有点赞、表情回应，也没有 JWT。我们要做的是：

- 用户在客户端对帖子的某一楼（post，即 pid）点表情。
- 回应存在我们自己的服务端，客户端从服务端读计数，渲染到帖子上。
- 服务端要知道"这个回应是哪个论坛用户做的"，并且只有该用户本人能代表自己写入。

论坛没有提供身份凭证，所以身份靠**用户自己的密钥对**来证明：客户端持有私钥，服务端持有公钥，公钥挂在论坛用户自己的资料上，由服务端从论坛读取来确认绑定关系。

## 2. 设计思路

### 2.1 身份：公钥放在论坛"自我介绍"里

- 客户端在本机生成 Ed25519 密钥对。私钥只保存在本机（macOS Keychain 或等价的安全存储），不导出、不上传。
- 公钥是 32 字节，base64url 编码后正好 43 个字符，无 padding。
- 公钥写在用户论坛资料的 **自我介绍**（bio）里，格式是：`<用户原有文字> nsh-pk:<43位公钥>`。
  - `nsh-pk:` 是标记，服务端取**最后一个**标记，之后必须正好 43 个合法字符，并且能解码成 32 字节、编码规范（非规范编码会被拒绝）。
  - 用户原有文字保留在前面，写入时只替换标记段，换钥时原文不动。
  - 必须满足论坛的自我介绍长度上限（上限未确认，需要在真实账号上测）。
- 自我介绍的 HTML 结构（已用真实主页确认）：

  ```html
  <th>自我介绍:</th>
  <td style="word-break:all">Make Everyday Count^<br>
  <br>
  9PcWhJmYGQvhn2LFvzN750-7_DjYsVL3U7IQZcHfN3A</td>
  ```

  `<br>` 才是换行，HTML 源码里的换行只是排版空白。解析时先去掉源码换行，再把 `<br>` 换成 `\n`，去掉标签，做 HTML 实体解码。页面编码是 GB18030。

### 2.2 绑定（每个用户做一次，换钥时重做）

用户第一次点赞时触发绑定：

1. 客户端调 `POST /bind/challenge`，带 `uid`，服务端返回一次性 nonce（5 分钟有效）。
2. 客户端提示用户"将把自我介绍改为公钥"并请求确认，然后取论坛验证码（`ajax.php?action=updateseccode` 返回 `seccode.php?update=ID` 图片），由**用户自己输入**验证码，客户端不识别、不绕过。客户端用用户自己的论坛会话提交资料修改，把自我介绍改成 `原文 nsh-pk:<公钥>`。
3. 客户端调 `POST /bind/complete`，带 `uid`、`nonce`、`sig`。`sig` 是私钥对下面这段消息的签名：

   ```
   nsh-bind-v1\n<uid>\n<nonce>     （UTF-8，\n 为换行）
   ```

4. 服务端：
   - 原子地消费 challenge（一次性）。
   - 匿名 GET `https://www.4d4y.com/forum/space.php?uid=<uid>`，解析自我介绍。
   - 用标记取公钥，用这个公钥验证 `sig`（证明客户端持有私钥）。
   - 检查公钥没有绑定到其他 uid。
   - 写入绑定。如果该 uid 之前绑过别的钥，旧钥的反向索引一并删除（即旧钥立即失效）。

服务端不需要任何论坛账号，也不保存任何论坛密码或 cookie。

### 2.3 每次请求都签名（写入和读取都一样）

所有业务接口都要签名。签名覆盖字段、时间戳和 nonce，服务端的检查顺序是：格式 → 时间窗口（±300 秒）→ 查绑定的公钥 → 验签 → nonce 未用过（验签通过后才记录，防止未认证的请求灌满 nonce 表）。

- **写入** `POST /reactions`，body：`{uid, pid, emoji, action, ts, nonce, sig}`。
  - `action` 只能是 `add` 或 `remove`，是显式动作而不是"切换"，所以重放和重试是幂等的。
  - 签名消息：`nsh-reaction-v1\n<action>\n<uid>\n<pid>\n<emoji>\n<ts>\n<nonce>`。
  - 存储：同一 `(pid, uid, emoji)` 只有一行，重复 add 没有副作用。
- **读取** `GET /reactions?uid=&pids=&ts=&nonce=&sig=`。
  - `pids` 是逗号分隔的 pid 列表，最多 50 个。签名消息用的是**原样的 pids 字符串**，客户端必须用同一字符串签名。
  - 签名消息：`nsh-read-v1\n<uid>\n<pids>\n<ts>\n<nonce>`。
  - 返回 `{"counts": {"<pid>": {"<emoji>": n, ...}}}`。
  - 目前没有返回"当前用户是否已点过某个表情"的字段，这是待办（见第 7 节）。

### 2.4 为什么不是 JWT / PM bot / 发帖存公钥

- 论坛没有 JWT，也不能让我们签发身份令牌。
- 私信 bot 需要 bot 账号的密码，每次登录都要私信握手，发信量大，而且有论坛规则风险。
- 公开发帖存公钥会在论坛里留下大量噪音，容易违规。
- 自我介绍方案只需要匿名读取公开主页，服务端不需要登录论坛。

## 3. 已经部署的资源

账号：阿里云主账号，CLI profile `fc-dev`（OAuth），地域 `cn-hangzhou`。

| 资源 | 值 |
|---|---|
| 表格存储实例 | `nsh-reactions`（SSD，按量付费，cn-hangzhou） |
| 表 `bindings` | 主键 `uid`（字符串）。用户绑定：`uid` → `key`。反向索引：pk 为 `k:<key>`，属性 `uid`。 |
| 表 `reactions` | 主键 `pid`、`ukey`（字符串，`ukey = "<uid>|<emoji>"`）。属性 `uid`、`emoji`。 |
| 表 `nonces` | 主键 `uid`、`nonce`（字符串）。TTL 设为 86400 秒（控制台最小值，填 600 会被拒绝）。过期的行由服务端按 `expires_at` 判断，不依赖 TTL 删除。bind challenge 也存在这张表，nonce 值带 `bind:` 前缀。 |
| RAM 角色 | `nsh-reactions-fc`（ARN `acs:ram::1877050800321466:role/nsh-reactions-fc`），信任方 `fc.aliyuncs.com` |
| 自定义策略 | `nsh-reactions-ots`，只允许 `ots:PutRow / GetRow / DeleteRow / GetRange / BatchGetRow`，资源 `acs:ots:cn-hangzhou:1877050800321466:instance/nsh-reactions/table/*` |
| 函数 | `nsh-reactions-api`，runtime `python3.10`，handler `handler.handler`，内存 256 MB，超时 10 秒，`internetAccess: true`，role 为上面的角色 |
| 函数环境变量 | `OTS_ENDPOINT=https://nsh-reactions.cn-hangzhou.tablestore.aliyuncs.com`，`OTS_INSTANCE=nsh-reactions` |
| 公网 HTTP 触发器 | `public-http`，匿名，方法 GET 和 POST |
| 公网 URL | `https://nsh-reaions-api-vvogamgrmc.cn-hangzhou.fcapp.run`（注意域名里是 `reaions`，这是 FC 生成的地址，照抄即可） |

几个要点：

- **运行时必须是 python3.10**。阿里云文档显示 python3.10 预装了 `tablestore` 5.4.1；python3.12 仍在公测，预装列表里没有 tablestore。所以部署包里**不带** tablestore SDK。
- 部署包里只有我们自己的 `.py` 文件，约 6–12 KB。`cryptography` 已经去掉，Ed25519 验签是纯 Python 实现（`signing.py`）。
- FC 的凭证通过 `context.credentials` 注入（来自角色），代码里不保存任何 AK。
- 公网 URL 目前是开放的。任何人都能访问，但写入和读取都要签名，读计数也一样。没有签名的请求返回 400/401。

## 4. 代码结构（`server/`）

| 文件 | 作用 |
|---|---|
| `marker.py` | 公钥的 base64url 校验（43 字符、32 字节、规范编码）；`extract_key`（取最后一个 `nsh-pk:` 标记）、`embed_key`（写入时保留原文、替换标记段、检查长度上限） |
| `signing.py` | 纯 Python Ed25519 验签（RFC 8032）。`verify(public_key_text, message, signature_text)`。已用 `cryptography` 对比 60 组随机签名，结果一致。 |
| `reactions.py` | 业务逻辑：`handle_reaction`（写入）、`handle_counts`（读取）、`canonical_message`、`read_message`。依赖一个 Store 接口，不直接碰 FC。 |
| `bind.py` | 绑定逻辑：`start`（发 challenge）、`complete`（读主页、解析、验签、写绑定）、`bio_from_profile`（解析自我介绍）、`fetch_profile`（urllib 匿名 GET，GB18030 解码，10 秒超时） |
| `store_tablestore.py` | `TableStoreStore`：用 tablestore SDK 实现 Store 接口，包括 bindings、reactions、nonces、challenge、key 反向索引 |
| `handler.py` | FC 入口。路由表：`/health`、`/reactions`（GET/POST）、`/bind/challenge`（POST）、`/bind/complete`（POST）。`_store_for(context)` 用 FC 凭证构造 OTSClient（`sts_token=creds.security_token`）。 |
| `requirements.txt` | 仅供本地测试参考，**部署包不需要**（`cryptography` 只在测试中使用） |
| `tests/test_core.py` | 验签、标记、写入、读取、nonce、时间窗口的测试；内存 Store（`MemoryStore`）在这里定义 |
| `tests/test_bind.py` | 绑定流程测试：解析、一次性 challenge、钥不在自我介绍、签名错误、他人的钥、换钥、抓取失败 |
| `tests/test_handler.py` | 路由测试：健康检查、未签名读取被拒、签名写入后签名读取、bind 路由 |

### 测试环境

tablestore SDK 的版本要和线上一致（5.4.1）。`cryptography` 只用于测试生成密钥。

```bash
python3 -m venv /tmp/nsh-test-venv
/tmp/nsh-test-venv/bin/pip install "cryptography==46.0.3" "tablestore==5.4.1"
cd server
/tmp/nsh-test-venv/bin/python -m unittest tests.test_core tests.test_handler tests.test_bind
```

当前结果：28 个测试全部通过。

### 打包和部署

```bash
D=/tmp/nsh-reactions-min; rm -rf $D; mkdir -p $D
cp server/{marker,signing,reactions,store_tablestore,handler,bind}.py $D/
cd $D && zip -qr /tmp/nsh-reactions-min.zip .
# 更新代码：把 zip 做成 base64，放进 {"code":{"zipFile":"..."}}，然后
aliyun fc PUT /2023-03-30/functions/nsh-reactions-api --region cn-hangzhou \
  --header "Content-Type=application/json" --body "$(cat /tmp/update-body.json)"
```

注意：`aliyun` CLI 的请求体要放在命令行参数里，所以 zip 必须足够小（当前约 9 KB 的 base64）。如果代码包超过约 500 KB，要改用 OSS 中转。

## 5. 当前状态与阻塞点

### 已验证

- 公网 `GET /health` → 200。
- 公网 `GET /reactions`（无签名）→ 400 `bad_ts`，匿名读取被拒绝。
- 公网 `POST /bind/challenge` → 200，返回 nonce。
- 账号内调用 `POST /reactions`（uid 未绑定）→ 403 `not_bound`，说明 `bindings` 表可读。
- 账号内调用 `GET /reactions`（有效读取）→ 200，空计数，说明 `reactions` 表可读。
- 单元测试 28 个全部通过。

### 阻塞：4d4y 拒绝了 FC 的请求

`POST /bind/complete`（uid 205208）时，函数从 FC 请求 `https://www.4d4y.com/forum/space.php?uid=205208`，返回：

```json
{"error":"profile_unavailable","detail":"HTTPError: HTTP Error 403: Forbidden"}
```

同一个 URL 从开发机（普通 GET，User-Agent 为 `nsh-reactions/1.0`）能拿到 HTTP 200 和 7300 字节的 GBK 页面。所以很可能是 4d4y 拦截了阿里云的出口 IP 或 FC 的请求特征，不是页面本身的问题。之前假设"FC 不会触发 CF"，这个假设不成立。

**我们决定不做的事**：换 User-Agent 伪装、用无头浏览器过验证、把用户的会话 cookie 放到服务端。这些都属于绕过站点的反机器人拦截，不做。

可选的解决路径（需要人决定）：

1. **请 4d4y 管理员放行**阿里云出口 IP 或这个服务的请求。最干净，但依赖站点配合。
2. **让客户端读取自我介绍**（用户在自己的会话里访问论坛，客户端已经能通过 CF），然后把读到的文本连同 challenge 签名一起交给服务端。**但服务端无法独立确认 bio 的内容**，有被伪造的风险：攻击者可以声称某个 uid 的 bio 里是自己的钥。这个方案必须重新设计信任模型，不能直接替换。
3. 把抓取放在**用户设备上**做，服务端只做验签。同样需要重新设计，不能单独替换。

## 6. 调试用的临时代码

`bind.py` 的 `profile_unavailable` 响应里带了 `detail` 字段（异常类型和前 160 个字符的错误信息，不含敏感数据）。定方案后应当删除，只保留错误码。

## 7. 待办（按优先级）

1. **解决抓取问题**（见第 5 节）。这是绑定能不能跑通的前提。
2. **自我介绍长度上限**：在真实账号上测，确认标记和公钥加上原文是否超过上限。
3. **换钥后的旧钥失效**：目前只有客户端主动走绑定流程时，旧钥才会失效。如果用户直接在论坛改了自我介绍、没有重新绑定，旧钥会一直有效，直到服务端重新核对。需要定核对策略（例如每次验签前，如果缓存的 bio 超过 5 分钟就重新读取）。
4. **"当前用户是否已点过"字段**：`GET /reactions` 目前只返回计数。客户端要显示"我已点过"，需要返回当前 uid 的回应列表，或者在 counts 里加一个 `mine` 字段。
5. **删除 `detail` 调试字段**。
6. **客户端改造**（未开始）：`src/ui/reactions.ts` 的 `toggleReaction` 目前只写本地 `Storage`。计划改为：先乐观更新本地，再调 API；失败回滚。首次点赞触发绑定流程。数字键（1–4）调用同一个 `toggleReaction`，会自动走新路径，但它的"未登录也能用"的说明需要改掉。快捷栏的使用频率继续留在本地。
7. **服务端的测试覆盖**：`store_tablestore.py` 目前没有单元测试，只能靠线上验证。可以写一个假的 OTSClient 来测条件写入和 challenge 的一次性。
8. **服务关联角色**：创建触发器时 FC 提示 `AliyunServiceRoleForFC` 未启用，列出触发器的接口也报同样的错误，但触发器已创建。不影响当前使用，需要时再检查。

## 8. 已确定的决定（来自与用户的讨论）

- 回应**按帖子（pid）加表情**，不是按帖子的一次点赞。
- 快捷栏的使用频率**留在本地**。
- 本地已有的回应**直接丢弃**，不迁移。
- 绑定**在用户第一次点赞时完成**。
- 自我介绍中已有的内容**保留**，公钥追加在末尾，用 `nsh-pk:` 标记区分。
- 服务端部署在阿里云 FC，由我写代码并部署。
- **读取也需要签名**（用户明确要求，已实现）。
- 换钥后**旧钥立即作废**，不需要过渡期，也不需要旧钥签名的撤销声明。
- 存储选 TableStore，已建表。
- 不使用 headless 浏览器或其他方式绕过 Cloudflare / 站点的反机器人检测。

## 9. 安全注意

- 用户曾在对话中粘贴过论坛的完整 cookie（`cdb_auth`、`cf_clearance` 等）。这些是登录凭证，应当在论坛上退出再登录，让旧会话失效。
- 私钥只在客户端本机保存。服务端只保存公钥。
- 服务端不保存论坛密码或 cookie。
- FC 凭证来自角色，不保存 AK。
- 公网 URL 公开，依赖签名和时间窗口防重放。nonce 存储在 TableStore，按 `(uid, nonce)` 去重。
- 自我介绍和公钥是公开信息。私钥绝不能写入论坛、日志或服务端。
- 诊断信息中不要打印 sig、私钥、cookie。

## 10. 相关路径

- 服务端代码：`server/`（本目录）
- 客户端相关：`src/ui/reactions.ts`、`src/ui/MessageActions.tsx`、`src/ui/Thread.tsx`（悬停栏和数字键）、`src/discuz/parse.ts`（PM 与解析）、`src/discuz/client.ts`（论坛请求和 GB18030 编码）
- 之前的交接文档（阿里云 CLI 与 FC 烟雾测试）：`outputs/fc-handoff-2026-11-14.md`（如果存在）
