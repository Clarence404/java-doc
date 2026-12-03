---
description: OT 与 CRDT、操作日志与版本号、按文档路由与广播、离线合并、快照与历史版本、光标与在线状态、容量估算
---

# 协同编辑

> 前置阅读：[WebSocket](/netty/10_websocket)、[即时通讯](./18_im)、[分布式理论](/distributed/1_theorem)

协同编辑让多人同时改同一篇文档且各端最终一致，难点在于并发操作怎么合并。本篇讲 OT 与 CRDT 两条路线、操作日志与服务端排序、离线合并、快照与历史版本和光标同步。

---

## 一、需求与挑战

### 1、功能范围

| 功能 | 要求 |
|------|------|
| 实时协作 | 多人同时编辑同一篇文档，别人的修改在百毫秒级内出现 |
| 本地优先 | 自己的输入立刻生效，不等服务端确认，网络卡顿时也不能卡输入 |
| 光标与在线 | 看到谁在线、各自的光标和选区 |
| 离线编辑 | 断网后继续编辑，恢复网络后自动合并 |
| 历史版本 | 按时间查看历史版本、看出谁改了什么，可以恢复到某个版本 |
| 权限 | 只读、评论、编辑分开控制，权限变更立即生效 |

协同编辑和 [即时通讯](./18_im) 一样靠长连接实时推送、靠服务端版本号补洞，区别在于 IM 的消息彼此独立，而协同编辑的操作改的是同一份数据，**后到的操作必须基于先到的操作调整**，否则各端看到的内容就分叉了。

### 2、挑战

| 挑战 | 说明 |
|------|------|
| 并发冲突 | 两个人基于同一个版本各改一处，直接按原位置执行，两端结果不同 |
| 收敛 | 不管操作以什么顺序到达，所有端最后的内容必须一字不差 |
| 意图保留 | 合并后的结果要符合各自的本意：A 在某个词后插入，B 删了前面一段，A 插入的内容不能跑到别处 |
| 操作量大 | 每次按键都是一个操作，一篇文档一天可能产生几万个，存储和加载都要控制 |
| 离线 | 离线越久，要合并的操作越多，冲突也越多 |
| 有状态 | 服务端要在内存里保留文档和最近的操作，节点故障时要能接管 |

---

## 二、OT 与 CRDT 两条路线

合并并发修改的方法有两类：**OT（Operational Transformation，操作变换）** 在执行别人的操作前先把位置换算一遍；**CRDT（Conflict-free Replicated Data Type，无冲突复制数据类型）** 让操作本身不依赖位置，按任何顺序执行结果都一样。

### 1、OT：按先后顺序变换位置

![OT：并发操作经过变换后收敛](../assets/scenario/collab-ot-transform.svg)

文档是 `abc`，A 在位置 1 插入 `X`，B 同时删除位置 2 的 `c`。服务端先收到 A 的操作，定为版本 6；B 的操作基于版本 5，而版本 6 在它前面插入了一个字符，所以服务端把它变换成 `delete(3)` 再执行，定为版本 7。如果不变换，A 那边执行 `delete(2)` 删掉的是 `b`，两端就分叉了。

纯文本只有插入和删除两种操作，变换规则如下（`applied` 是全序里排在前面、已经执行的操作）：

| 待执行的操作 | 已执行的操作 | 变换规则 |
|------|------|------|
| 插入 `pos` | 插入 `p`，长度 `n` | `p <= pos` 时 `pos += n`；位置相同时按服务端顺序，先到的在左边 |
| 插入 `pos` | 删除 `[p, p+n)` | 插入点在删除区间之后时 `pos -= n`；落在区间内时移到 `p` |
| 删除 `[pos, pos+len)` | 插入 `p`，长度 `n` | 插入点在删除区间之前时 `pos += n`；插入点落在区间内时拆成两段删除，不能把别人刚插入的内容一起删掉 |
| 删除 `[pos, pos+len)` | 删除 `[p, p+n)` | 去掉两段重叠的部分，再按前面删掉的长度左移 |

- **需要一个中心服务端定顺序**：OT 的变换函数只要满足「先执行 A 再执行变换后的 B」与「先执行 B 再执行变换后的 A」结果相同（学术上叫 TP1），前提是有一个地方给所有操作排出唯一顺序。没有中心节点的 OT 还要满足更苛刻的 TP2，历史上不少算法后来被证明有反例，所以工程上的 OT 都是客户端—服务端结构，源自 1995 年的 Jupiter 系统，Google Docs 用的就是这一类
- **服务端的职责**：对每篇文档串行处理提交，把基于旧版本的操作逐个对已执行的操作做变换，分配版本号，落库后广播
- **难点在变换函数**：纯文本只有四种组合，富文本（格式区间）、表格、树结构的组合数成倍增加，每一种都要保证收敛，自己实现很容易出错

### 2、CRDT：给每个字符一个唯一 ID

CRDT 不用位置下标描述操作，而是给每个插入的字符一个全局唯一的 ID（通常是「客户端 ID + 该客户端的自增计数」），插入写成「在 ID 为 x 的字符后面插入」，删除写成「把 ID 为 y 的字符标记为已删除」。

还是 `abc` 的例子：三个字符的 ID 是 `(1,1) (1,2) (1,3)`。A 在 `(1,1)` 后插入 `X`，得到 ID `(7,1)`；B 删除 `(1,3)`。这两个操作都不依赖对方，任何一端按任何顺序执行，结果都是 `aXb`。

- **并发插入在同一位置**：A 和 B 都在 `a` 后面插入，算法用确定的规则（比如比较客户端 ID）决定谁在前，所有端算出同一个顺序
- **删除只做标记**：被删的字符留下墓碑（tombstone），因为别人可能正在它后面插入；墓碑和每个字符的 ID 是 CRDT 的额外开销
- **服务端不参与正确性**：操作可交换、可重复执行，服务端只负责转发和持久化，不需要变换，也不需要给操作排唯一顺序，甚至可以点对点同步
- **收敛有保证，意图不一定**：两个人同时在同一处输入整段文字，有的算法会把两段交错在一起；这类问题有专门的研究（见参考资料中 Kleppmann 的 CRDTs: The Hard Parts）

CRDT 有两种形式：状态型（合并整份状态）和操作型（只传增量操作），文本协同用的基本都是传增量。从一致性模型上说，CRDT 提供的是强最终一致：收到同样一组更新的副本，状态一定相同，见 [分布式理论 · 一致性模型（从强到弱）](/distributed/1_theorem#_2、一致性模型-从强到弱)。

### 3、主流实现

| 实现 | 路线 | 定位 |
|------|------|------|
| ShareDB | OT | Node.js 实现的实时数据库后端，自带 json0 类型（JSON 文档上的插入、删除、数字加减），也可以注册富文本等其他 OT 类型；数据库适配器有 MongoDB、PostgreSQL，多实例靠发布订阅适配器同步 |
| Yjs | CRDT | 基于 YATA 算法的 CRDT 库，提供共享的 Text、Array、Map、XML 类型，主流富文本编辑器都有绑定；网络与存储由 provider 负责，如 y-websocket、y-indexeddb；服务端常用 Hocuspocus |
| Automerge | CRDT | JSON 风格的文档，默认保留完整修改历史；核心是 Rust 实现，前端通过 WebAssembly 使用，配套 automerge-repo 负责网络与存储，另有官方的 Java 绑定 automerge-java（仍是 0.x 版本） |

Figma 的多人协作走的是第三条路：服务端作为中心权威，按属性「后写覆盖」，借鉴了 CRDT 的思路但没有用完整的 CRDT，这对设计稿这类以对象属性为主、很少有长文本并发的数据足够了。

### 4、怎么选

| 对比项 | OT | CRDT |
|------|------|------|
| 服务端 | 必须有，且每篇文档串行处理 | 只需转发与存储，可以多节点同时接收 |
| 离线 | 离线越久，重连时要变换的操作越多 | 天然支持，合并只是交换缺少的更新 |
| 数据开销 | 文档本身之外只有操作日志 | 每个字符带 ID，删除留墓碑，内存与存储更大 |
| 服务端校验 | 操作是明文结构，能按路径做权限与格式校验 | 更新是编码后的二进制，校验要先解码 |
| Java 生态 | 没有成熟库，通常自己实现纯文本或基于 json0 思路实现 | Yjs 没有官方 Java 实现，常见做法是协同服务用 Node（Hocuspocus），Java 负责鉴权与元数据 |

- **在线为主、需要服务端强控制**（企业文档、审计）：OT 或「中心服务端 + CRDT」都可以，中心服务端让权限、审计、历史都好做
- **离线和多端是核心需求**（笔记、移动端）：CRDT
- **不要自己写变换函数或 CRDT 算法**：用现成库，自己只做服务端的路由、存储与权限

本篇后面以「中心服务端」为主线，OT 与 CRDT 在每一节分别说明差异。

---

## 三、文档模型与操作日志

### 1、操作带版本号

文档 = 某个版本的快照 + 之后的操作日志。OT 中每个操作都带三类信息：

| 字段 | 谁生成 | 作用 |
|------|------|------|
| `v`（版本号） | 服务端，文档内连续递增 | 客户端提交时带上它基于的版本；服务端据此找出客户端没见过的操作做变换 |
| `src` + `seq` | 客户端 ID 与客户端内自增序号 | 重连后重发时去重，作用同 IM 的 `clientMsgId` |
| `op` | 客户端 | 操作本身，如 json0 的 `{"p": ["body", 5], "si": "X"}` 表示在 `body` 字段的位置 5 插入 `X` |

和 [即时通讯 · 三个 ID](./18_im#_1、三个-id) 的会话内 `seq` 不同，文档版本号**必须连续**：版本 7 的内容依赖版本 6，缺一个就无法回放，所以版本号不能靠 Redis 预分配后允许跳号，而是由文档归属节点在内存里加一、落库时由主键兜底。

CRDT 没有全局版本号，用**状态向量**（state vector，「每个客户端 ID → 已收到的最大计数」）描述「我有哪些更新」，同步时双方交换状态向量，只发对方缺的部分。

### 2、持久化

OT 的操作日志与快照：

```sql
-- 操作日志：按 doc_id 分片，一篇文档的操作在同一个库，回放是单分片范围扫描
CREATE TABLE collab_op (
    doc_id     BIGINT       NOT NULL,
    version    BIGINT       NOT NULL,        -- 执行这个操作之后的版本
    src        VARCHAR(32)  NOT NULL,
    seq        BIGINT       NOT NULL,
    op         JSON         NOT NULL,        -- 变换之后、实际执行的操作
    user_id    BIGINT       NOT NULL,        -- 历史版本里显示「谁改的」
    created_at BIGINT       NOT NULL,
    PRIMARY KEY (doc_id, version)            -- 两个节点同时写一篇文档时，第二个撞主键
);

-- 快照：只保留最新一份，历史快照放对象存储（见第六节）
CREATE TABLE collab_snapshot (
    doc_id     BIGINT   NOT NULL PRIMARY KEY,
    version    BIGINT   NOT NULL,
    data       LONGBLOB NOT NULL,            -- 大文档只存对象存储的地址
    updated_at BIGINT   NOT NULL
);
```

- 日志里存**变换之后**的操作：回放时按版本号顺序直接执行，不用再变换
- 先写操作日志、再回确认：确认的含义是「服务端不会丢这个操作」，和 IM 落库后才 ACK 是一个道理
- 快照异步生成，不在提交路径上，最新快照落后几百个版本也没关系，加载时回放即可

CRDT 的更新可以按任意顺序、重复执行，存储更简单：追加写入一张 `collab_update(doc_id, id 自增, update 二进制, created_at)`，加载时把所有行合并成一个文档即可，定期把多行压缩成一行（见第六节）。

---

## 四、服务端排序与广播

![协同编辑整体架构](../assets/scenario/collab-arch.svg)

### 1、按文档路由到同一节点

OT 要求同一篇文档的提交串行处理，最直接的做法是**一篇文档在同一时刻只由一个节点负责**：内存里保存它的最新内容和最近的操作，所有编辑这篇文档的连接都把操作转给这个节点。

| 做法 | 说明 |
|------|------|
| 网关按 docId 哈希 | 负载均衡按 URL 里的 docId 做一致性哈希，见 [一致性哈希 · 负载均衡的会话亲和](/distributed/2_consistent_hashing#_3、负载均衡的会话亲和)；简单，但扩缩容时部分文档会换节点，要等旧节点处理完再切 |
| 归属租约 | Redis 里 `collab:owner:{docId}` → 节点 ID，`SET NX PX 15000` 抢占、每 5 秒续期；网关查表转发，查不到时按哈希选一个节点去抢 |

节点宕机后租约过期，其他节点接管：从数据库读最新快照、回放之后的操作，重建内存状态，客户端重连后继续。租约可能出现两个节点同时认为自己是归属者（旧节点 GC 停顿后醒来），这时**数据库主键 `(doc_id, version)` 是最终防线**：后写的那个撞主键，立即放弃这篇文档、断开它上面的连接，原理同 [分布式锁 · 租约过期与 Fencing Token](/distributed/4_lock#三、租约过期与-fencing-token)。

CRDT 不需要串行，同一篇文档可以由多个节点同时接收，节点之间转发更新即可：Hocuspocus 的 Redis 扩展在实例之间同步文档更新与光标（不负责存储，每个实例都要处理所有消息）；Yjs 作者维护的 y-redis（新版名为 y/hub）把每篇文档的更新追加到 Redis Stream，由独立的 worker 合并后写入 S3 或 PostgreSQL。即便如此，**把同一篇文档集中到少数节点**仍然划算：内存里只保留一份文档，广播不用跨节点。跨节点转发的通用做法见 [WebSocket · 集群部署与消息推送](/netty/10_websocket#四、集群部署与消息推送) 与 [Redis 典型应用场景 · Redis 做消息队列](/cache/4_redis_scenario#五、redis-做消息队列)。

### 2、消息格式

客户端与服务端之间走 WebSocket，主要有四类消息：

```json
// 客户端提交：基于版本 41，客户端内第 12 个操作
{"type": "op", "doc": "d123", "v": 41, "src": "c7f2", "seq": 12, "op": [{"p": ["body", 5], "si": "X"}]}

// 服务端确认：这个操作落库后成为版本 42
{"type": "ack", "doc": "d123", "src": "c7f2", "seq": 12, "v": 42}

// 广播给其他人：变换之后的操作，以及执行后的版本号
{"type": "op", "doc": "d123", "v": 42, "src": "c7f2", "seq": 12, "op": [{"p": ["body", 7], "si": "X"}]}

// 光标与在线状态：只转发，不落库（见第七节）
{"type": "presence", "doc": "d123", "src": "c7f2", "cursor": {"anchor": 18, "head": 18}}
```

### 3、服务端处理提交

```java
/** 一次提交：基于 baseVersion 产生的操作，(src, seq) 用于重发去重 */
public record SubmitOp<O>(long docId, long baseVersion, String src, long seq, long userId, O op) {}

public record OpRecord<O>(long docId, long version, String src, long seq, long userId, O op) {}

public record SubmitAck(String src, long seq, long version) {}

/** 具体的 OT 类型（纯文本、json0 风格的 JSON）实现这两个方法 */
public interface OtType<O> {
    O transform(O op, O applied);              // applied 在全序里排在前面，返回在它之后执行的 op
    byte[] apply(byte[] snapshot, O op);
}

/** 每篇文档一个实例，只存在于归属节点；所有提交在同一个单线程执行器里串行处理 */
public class DocSession<O> {

    private static final int MAX_BEHIND = 10_000;           // 落后太多不再变换，让客户端重新加载

    private final long docId;
    private final OtType<O> type;
    private final OpStore<O> store;
    private final Broadcaster broadcaster;
    private final Executor serial;                          // 单线程：同一篇文档不需要加锁
    private byte[] snapshot;                                // 接管时从最新快照 + 回放操作日志得到
    private long version;                                   // 构造方法省略

    public CompletableFuture<SubmitAck> submit(SubmitOp<O> req) {
        return CompletableFuture.supplyAsync(() -> handle(req), serial);
    }

    private SubmitAck handle(SubmitOp<O> req) {
        if (req.baseVersion() > version) {
            throw new IllegalArgumentException("base version ahead of server");
        }
        if (version - req.baseVersion() > MAX_BEHIND) {
            throw new DocTooOldException(docId, version);  // 客户端拉最新快照，自己的本地修改走离线合并
        }
        O op = req.op();
        // 客户端没见过的操作：内存里保留最近一段，不够时从 collab_op 按版本范围读
        for (OpRecord<O> applied : store.opsAfter(docId, req.baseVersion(), version)) {
            if (applied.src().equals(req.src()) && applied.seq() == req.seq()) {
                // 重发：第一次提交时基于的也是 baseVersion，执行过的话一定在这段里
                return new SubmitAck(req.src(), req.seq(), applied.version());
            }
            op = type.transform(op, applied.op());
        }
        OpRecord<O> rec = new OpRecord<>(docId, version + 1, req.src(), req.seq(), req.userId(), op);
        try {
            store.insert(rec);                             // 先落库再改内存
        } catch (DuplicateKeyException e) {
            throw new OwnershipLostException(docId);       // 另一个节点也在写这篇文档，本节点退出
        }
        snapshot = type.apply(snapshot, op);
        version = rec.version();
        broadcaster.toOthers(docId, req.src(), rec);       // 已落库才广播
        return new SubmitAck(req.src(), req.seq(), rec.version());
    }
}
```

- **串行靠单线程执行器**：每篇文档绑定到固定的一个线程（如按 docId 取模选线程池里的单线程执行器），不同文档并行，同一文档无锁
- **去重不需要额外的表**：重发的操作基于的版本和第一次一样，第一次如果已经执行，一定在 `baseVersion` 之后的那段操作里，顺着变换循环就能查到
- **落后太多直接拒绝**：变换的代价与落后的版本数成正比，长时间离线的客户端改走第五节的流程

### 4、客户端：一次只有一个待确认的操作

服务端只按版本号变换，客户端要配合：

- **同一时刻最多一个已发出、未确认的操作**（inflight），之后的输入合并（compose）成一个待发送的操作，收到确认后再发下一个。这样服务端收到的操作 `baseVersion` 都比较新，变换次数少
- **收到别人的操作**：先对自己的 inflight 和待发送操作做变换，再执行到本地编辑器；变换规则与服务端对称，位置相同时让服务端已定序的操作在左边
- **版本号必须连续**：收到的广播版本号不是本地版本加一时，说明中间漏了，按版本范围拉取补齐后再执行，和 IM 按 seq 补洞是同一个思路，见 [即时通讯 · 消息顺序与可靠性](./18_im#四、消息顺序与可靠性)
- **超时与重连**：确认超时就用原来的 `baseVersion`、`src` 与 `seq` 重发，服务端按上面的规则去重；断线重连时先从本地版本号拉取缺失的操作，里面如果有自己那个 inflight 操作（`src` 与 `seq` 相同），说明已经执行过，当作确认处理，否则再重发

### 5、权限与热点文档

- **权限在服务端校验**：只读、仅评论的用户提交编辑操作直接拒绝；OT 的操作是明文结构，可以按路径判断（如只允许改评论字段）；CRDT 的更新要解码后才能判断，所以 Hocuspocus 这类服务端在连接建立时就按权限决定是否只读
- **权限撤销立即生效**：撤销时由归属节点主动断开该用户在这篇文档上的连接，而不是等下次提交
- **热点文档**：全员大会的会议纪要可能有几千人同时打开，大多数只看不改。查看者的推送按 200–500 毫秒合并一次再下发，编辑者实时推送；产品上限制同时编辑的人数，超出后新进入的人只读，热点的通用处理见 [热点问题](/high-con/6_hotspot)

---

## 五、离线编辑与合并

### 1、OT：带着旧版本号补交

- 离线时客户端照常编辑，操作合并后存在本地（IndexedDB 或移动端数据库），同时记住它们基于的版本号
- 恢复网络后先拉取离线期间别人的操作，客户端在本地把自己的操作对它们做变换，再按正常流程提交；也可以直接提交旧版本号，由服务端变换
- 离线时间长、两边改动都很多时，变换的成本和「合并后的结果是否合理」都会变差：服务端对落后超过阈值（如上文的 1 万个版本）的提交直接拒绝，客户端提示冲突，把本地修改另存为一个副本，让用户手动合并

### 2、CRDT：交换缺少的更新

CRDT 的离线合并是自然的：本地修改和别人的修改都是独立的更新，重连后交换双方缺的部分即可。Yjs 的同步协议分两步：一端发送自己的状态向量（SyncStep1），另一端回复对方缺少的全部更新（SyncStep2），之后进入增量更新阶段。

```js
import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import { WebsocketProvider } from 'y-websocket'

const doc = new Y.Doc()
new IndexeddbPersistence('doc-123', doc)                                       // 本地持久化，离线编辑不丢
const provider = new WebsocketProvider('wss://collab.example.com', 'doc-123', doc)  // 重连后自动执行两步同步
```

### 3、合并之后仍要处理的问题

- **语义冲突算法不管**：两个人离线时都改了同一句话，算法保证结果一致，但可能是两段内容拼在一起；可以在合并后标出「离线期间被多人修改的段落」，提示用户检查
- **权限在离线期间变化**：用户离线时被取消了编辑权限，重连后提交的修改要整体拒绝，客户端保留本地副本，不能静默丢弃
- **文档在离线期间被删除或移动**：服务端返回明确的错误码，客户端把本地内容导出为新文档
- **离线时间设上限**：比如超过 30 天未同步的本地修改不再自动合并，只作为副本恢复

---

## 六、快照与历史版本

### 1、快照 + 增量回放

加载任意版本 = 取不晚于该版本的最近一个快照 + 回放之后的操作：

```sql
-- 加载版本 v：先取快照（最新快照或历史快照中 version <= v 的最近一个）
SELECT op FROM collab_op
WHERE doc_id = ? AND version > ? AND version <= ?    -- 快照版本、目标版本
ORDER BY version;
```

- **什么时候打快照**：每累计 500–1000 个操作，或最后一个编辑者离开、文档空闲 5 分钟后打一份，由归属节点异步写，不阻塞提交
- **回放成本可控**：快照间隔决定了最坏要回放多少个操作，文档打开时延就由它决定
- ShareDB 的做法与此相同：默认保存全部操作，可以按版本号或时间戳取历史快照，配置里程碑快照（milestone）后从最近的里程碑开始回放

### 2、用户看到的历史版本

用户需要的不是每次按键一个版本，而是「下午三点的样子」「张三改了什么」：

- **里程碑**：编辑活跃时每 30 分钟生成一个里程碑，用户手动命名的版本也是一个里程碑；里程碑保存完整快照，放对象存储，数据库只存地址与版本号
- **谁改了什么**：两个相邻里程碑之间的操作按 `user_id` 汇总，就是这一段时间里每个人的修改
- **恢复不是倒退**：恢复到某个历史版本，是计算出「当前内容 → 历史内容」的差异，作为一个**新的操作**提交，版本号继续往前走；别人正在编辑时也能正常合并，历史也不会丢

### 3、压缩

| 数据 | 做法 |
|------|------|
| OT 操作日志 | 同一个人几秒内的连续操作合并成一个再归档；30 天以前的操作只保留里程碑快照，日志删除或归档到对象存储，越早的历史粒度越粗 |
| CRDT 更新 | 定期把多行更新合并成一行：读出 `id <= maxId` 的所有行，合并（Yjs 用 `Y.mergeUpdates` 或载入文档后 `Y.encodeStateAsUpdate`），在一个事务里删除这些行并插入合并结果；合并期间新写入的行 `id > maxId`，不受影响 |
| CRDT 墓碑 | Yjs 默认开启垃圾回收，被删字符的内容会被清掉，只留很小的元数据；需要从 Yjs 内部恢复旧内容时要关闭 `gc`，代价是文档持续变大，所以更常见的是按里程碑保存完整快照 |
| 大快照 | 超过一定大小（如 1 MB）的快照放对象存储，见 [对象存储](/architecture/5_object_storage)；按时间分层存放见 [数据冷热分离](/architecture/4_cold_hot_data) |

---

## 七、光标与在线状态

光标、选区、「谁在线」这类数据叫 awareness（感知状态），特点是**只关心现在，不关心过去**：

- **不持久化**：只在内存里转发，节点重启丢了也无所谓，客户端会重新上报；不要写数据库，也不要进操作日志
- **超时下线**：每个客户端定期重发自己的状态，一段时间没收到就视为离线（Yjs 的 awareness 协议是 30 秒没更新就移除）；主动关闭页面时发一个空状态立即下线
- **只发最新值**：光标移动非常频繁，客户端按 100–200 毫秒节流，只发最后一个位置，中间值直接丢弃
- **位置要跟着文档变化**：别人在你光标前面插入了文字，你的光标位置要跟着后移。OT 下对光标位置做和操作同样的变换（ShareDB 的 presence 会用 OT 类型来变换光标）；CRDT 下用相对位置（Yjs 的 `Y.createRelativePositionFromTypeIndex`），锚定在字符 ID 上而不是下标上
- **身份由服务端填**：用户名、头像、颜色在服务端按登录身份写入后再转发，不能信客户端上报的名字
- **跨节点**：文档集中在一个节点时，在线成员就在这个节点的内存里；需要在文档列表页显示「谁正在看」时，用 Redis Hash 记录 `collab:online:{docId}`，字段是连接 ID，值里带最后心跳时间，读取方过滤掉超时的

---

## 八、容量估算

假设**编辑 DAU 500 万**，人均每天编辑 30 分钟，其中真正在输入的时间占 20%；输入时客户端按「一次只有一个待确认操作」合并，平均每秒提交 2 个操作；峰值是均值的 3 倍。单个操作平均 100 B，存储按 1 TB = 10^12 B 换算。

**操作提交 QPS**：

- 人均每天输入时间：30 分钟 × 20% = 6 分钟 = 360 秒
- 人均每天操作数：360 × 2 = 720 个
- 每天操作数：5,000,000 × 720 = 3,600,000,000 个（36 亿）
- 平均 QPS：3,600,000,000 ÷ 86,400 ≈ 41,667，约 4.2 万
- 峰值 QPS：41,667 × 3 ≈ 125,000，约 12.5 万

**广播与光标**：

- 每篇正在编辑的文档平均 3 人在线，一个操作广播给另外 2 人：峰值 125,000 × 2 = 25 万次推送/秒
- 峰值同时在线按 DAU 的 20%：5,000,000 × 20% = 100 万人；其中 30% 在移动光标，节流后每秒 2 次，再广播给 2 人：1,000,000 × 30% × 2 × 2 = 120 万次/秒
- 光标的推送量是操作的近 5 倍，这就是光标必须节流、只转发不落库的原因

**存储**：

| 数据 | 计算 | 结果 |
|------|------|------|
| 操作日志每天 | 3,600,000,000 × 100 B = 3.6 × 10^11 B | 360 GB/天 |
| 保留 30 天（单副本） | 360 GB × 30 | 10.8 TB |
| 保留 30 天（一主两从） | 10.8 TB × 3 | 32.4 TB |
| 最新快照 | 2 亿篇文档 × 平均 30 KB = 6 × 10^12 B | 6 TB |
| 里程碑快照每天 | 1,000 万篇被编辑的文档 × 3 个里程碑 × 30 KB = 9 × 10^11 B，压缩到四分之一 | 约 225 GB/天，一年约 82 TB（对象存储） |

**连接与节点**：

- 同时在线 100 万条 WebSocket 连接，协同的消息比 IM 频繁，网关单机按 20 万连接估算：1,000,000 ÷ 200,000 = 5 台，按 1.5 倍冗余部署 8 台
- 同时打开的文档：1,000,000 ÷ 2（平均每篇 2 人）= 50 万篇
- 每篇文档在内存里约 130 KB（内容 30 KB + 最近 1000 个操作 100 KB）：500,000 × 130 KB = 6.5 × 10^10 B = 65 GB
- 协同服务每台用 16 GB 放文档：65 ÷ 16 ≈ 4.1 台，考虑节点故障时接管、个别超大文档，按 2 倍以上冗余部署 10 台；用 CRDT 时每个字符带 ID，内存按 3–5 倍重新估算

**数据库**：峰值写入 12.5 万个操作/秒，按单分片 5,000 TPS 估算：125,000 ÷ 5,000 = 25，取 2 的幂 32 个分片。也可以让归属节点每 10 毫秒把手上所有文档的操作合并成一次批量插入、提交后再统一回确认（组提交），确认延迟多 10 毫秒，事务数降到每台每秒 100 次。

单机连接数、单分片 TPS 都要以压测为准，上面只是估算方法，见 [容量评估与规划](/high-con/8_capacity_planning)。

---

## 小结

- 协同编辑的核心是合并并发操作：OT 按服务端定下的顺序变换位置，CRDT 给每个字符唯一 ID，让操作与顺序无关
- OT 必须有中心服务端，同一篇文档串行处理；CRDT 的服务端只转发与存储，但工程上仍常用中心服务端来做权限、审计和历史
- 不要自己写变换函数或 CRDT 算法：OT 用 ShareDB 一类的成熟实现，CRDT 用 Yjs 或 Automerge，自己负责路由、存储与权限
- 文档 = 快照 + 操作日志；OT 的版本号连续，主键 `(doc_id, version)` 防止两个节点同时写；先落库再确认、再广播
- 一篇文档同一时刻只在一个节点上：按 docId 哈希或归属租约路由，节点故障后从快照与日志重建
- 客户端一次只有一个待确认的操作，用 `src + seq` 重发去重，版本号不连续就拉取补齐
- 离线合并：OT 落后太多就拒绝并另存副本；CRDT 交换状态向量后补齐，语义冲突和权限变化仍要单独处理
- 历史版本按里程碑保存，恢复是提交一个新操作；光标与在线状态节流、超时下线、不持久化
- 长连接的实现与集群部署见 [WebSocket](/netty/10_websocket)，断线重连与心跳的取值可参考 [即时通讯 · 心跳与断线重连](./18_im#八、心跳与断线重连)。

## 参考资料

- Ellis, Gibbs. Concurrency Control in Groupware Systems（SIGMOD 1989，OT 的起点）：[https://doi.org/10.1145/67544.66963](https://doi.org/10.1145/67544.66963)
- Shapiro 等. Conflict-free Replicated Data Types（SSS 2011）及更多论文索引：[https://crdt.tech/](https://crdt.tech/)
- Martin Kleppmann. CRDTs: The Hard Parts：[https://martin.kleppmann.com/2020/07/06/crdt-hard-parts-hydra.html](https://martin.kleppmann.com/2020/07/06/crdt-hard-parts-hydra.html)
- ShareDB 文档：[https://share.github.io/sharedb/](https://share.github.io/sharedb/)
- ShareDB 文档历史与里程碑快照：[https://share.github.io/sharedb/document-history](https://share.github.io/sharedb/document-history)
- json0 OT 类型：[https://github.com/ottypes/json0](https://github.com/ottypes/json0)
- Yjs 文档更新（可交换、可重复执行）：[https://docs.yjs.dev/api/document-updates](https://docs.yjs.dev/api/document-updates)
- Yjs Awareness：[https://docs.yjs.dev/api/about-awareness](https://docs.yjs.dev/api/about-awareness)
- y-protocols（同步与 awareness 协议）：[https://github.com/yjs/y-protocols](https://github.com/yjs/y-protocols)
- y-redis / y/hub：[https://github.com/yjs/y-redis](https://github.com/yjs/y-redis)
- Hocuspocus Redis 扩展：[https://tiptap.dev/docs/hocuspocus/server/extensions/redis](https://tiptap.dev/docs/hocuspocus/server/extensions/redis)
- Automerge：[https://automerge.org/docs/hello/](https://automerge.org/docs/hello/)
- automerge-java：[https://github.com/automerge/automerge-java](https://github.com/automerge/automerge-java)
- Figma. How Figma's multiplayer technology works：[https://www.figma.com/blog/how-figmas-multiplayer-technology-works/](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/)

> 下一篇：[附近的人](./20_geo_nearby) —— Redis GEO、过期成员清理、可见性控制、门店同步、司机派单防并发、Geohash 九宫格、位置隐私、容量估算
