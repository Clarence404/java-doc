---
description: 召回粗排精排重排与延迟预算、多路召回、实时特征与样本拼接、已曝光去重与打散、冷启动、A/B 实验、容量估算
---

# 推荐系统

> 前置阅读：[Feed 流](./15_feed_stream)、[搜索](./22_search_system)、[向量数据库](/ai/4_core_tech/1_vector_db)

推荐系统要在约 200 毫秒内从百万候选里挑出一页内容。本篇从后端视角讲召回到重排的漏斗与延迟预算、特征与样本、去重打散、冷启动和 A/B 实验，不展开模型原理。

---

## 一、需求与挑战

### 1、功能范围

| 功能 | 要求 |
|------|------|
| 首页推荐流 | 下拉刷新换一批，上滑加载更多，同一内容近期不重复出现 |
| 相关推荐 | 详情页下方「看了又看」「相似商品」，按当前物品找相似 |
| 实时反馈 | 刚点过的类目，下一次刷新就能多出一些；点了「不感兴趣」立刻不再出现 |
| 冷启动 | 新用户第一屏不空、不乱；新内容发布后能拿到第一批曝光 |

### 2、挑战

| 挑战 | 说明 |
|------|------|
| 延迟 | 整个请求 P99 约 200 ms，要串起召回、过滤、两轮打分和重排，每段都有预算 |
| 候选规模 | 物品池百万到千万级，不可能对每个都算模型，只能分层漏斗逐级缩小 |
| 依赖多 | 召回索引、特征、模型服务任何一个变慢，都不能拖垮整个请求 |
| 特征一致 | 训练用的特征和线上打分时的特征算法、取值时刻不一致，模型离线指标好、上线就失效 |
| 去重与多样性 | 用户每天刷几十屏，不能反复看到同一条，也不能一屏全是同一个类目 |
| 可验证 | 每次改动都要有对照组和置信结论，不能靠感觉上线 |

推荐流和 [Feed 流](./15_feed_stream) 的区别：Feed 流的候选是「关注的人发了什么」，按时间排序，难点在扩散；推荐流的候选是全站内容，按预测的点击或转化概率排序，难点在于在时间预算内挑准。

---

## 二、整体架构：召回、粗排、精排、重排

![推荐系统整体架构](../assets/scenario/recommend-arch.svg)

### 1、漏斗与延迟预算

| 阶段 | 输入 → 输出 | 做什么 | 延迟预算（P99） |
|------|------------|--------|----------------|
| 用户上下文 | — | 读画像、最近行为、实验分桶 | 10 ms |
| 召回 | 全量 → 约 2000 | 多路并行，每路按简单规则或向量近邻取候选 | 40 ms |
| 过滤 | 2000 → 约 1500 | 已曝光、已下架、拉黑、不感兴趣 | 10 ms |
| 粗排 | 1500 → 500 | 轻量模型（如用户向量与物品向量点积），可在编排服务内算 | 15 ms |
| 特征拉取 | 500 个物品 | 批量取物品特征、交叉特征 | 20 ms |
| 精排 | 500 → 50 | 远程模型服务批量打分，最贵的一步 | 60 ms |
| 重排与组装 | 50 → 10 | 打散、强插运营位、取详情、写日志 | 20 ms |

- **越往后越贵、候选越少**：召回只能用倒排、近邻这类 O(1) 或 O(log n) 的查询，精排才用上百个特征的大模型；漏斗的目的就是让大模型只算几百个
- **预算要分段卡死**：每段单独设超时，前一段超时不能把后一段的预算吃掉，否则一个慢依赖会让整体超时
- **在线、近线、离线三层**：在线是这一个请求里的计算；近线是 Flink 这类秒级更新的实时特征和曝光记录；离线是每天跑的模型训练、i2i 相似表和向量索引构建。能提前算的都往近线和离线挪

### 2、编排与结果组装

编排服务是无状态的 Java 服务，负责并行调度和兜底，不做模型计算。多路召回用 `CompletableFuture` 并行，每路单独超时：

```java
public RecResponse recommend(RecRequest req) {
    UserContext user = contextLoader.load(req.userId(), req.scene());      // 画像 + 实时行为 + 实验分桶

    // 1. 多路召回并行，单路超时或异常返回空，不影响其他路
    List<CompletableFuture<List<Candidate>>> futures = recallers.stream()
            .filter(r -> r.enabled(user))
            .map(r -> CompletableFuture.supplyAsync(() -> r.recall(user), recallPool)
                    .completeOnTimeout(List.of(), r.timeoutMs(), TimeUnit.MILLISECONDS)
                    .exceptionally(e -> List.of()))
            .toList();
    List<Candidate> recalled = merger.merge(futures.stream().map(CompletableFuture::join).toList());

    // 2. 过滤 + 粗排（本地计算）
    List<Candidate> coarse = coarseRanker.topN(filter.apply(user, recalled), 500);

    // 3. 精排：超时就沿用粗排分数，并打降级标记
    List<Candidate> fine = rankClient.scoreAsync(user, coarse)
            .completeOnTimeout(null, 60, TimeUnit.MILLISECONDS)
            .exceptionally(e -> null)
            .join();
    boolean degraded = fine == null;
    List<Candidate> ordered = degraded ? coarse : fine;

    // 4. 重排、组装、记录本次下发
    List<Candidate> page = reranker.rerank(user, ordered, req.size());
    String reqId = idGenerator.next();
    impressionLogger.logServed(reqId, user, page, degraded);                 // 下发日志 + 特征快照
    return RecResponse.of(reqId, page, user.experimentIds());
}
```

- `completeOnTimeout` 只让调用方不再等待，后台任务仍会跑完，所以召回线程池必须有界，并配合 [线程池](/java/28_topic_thread_pool) 的拒绝策略；超时与取消的细节见 [CompletableFuture](/java/29_topic_completable_future)
- 推荐接口只返回物品 ID 和推荐元数据，标题、图片、价格由详情服务批量读取（走 [商品详情页](./3_product_detail) 的缓存），点赞数等展示用计数来自 [计数服务](./17_counter)
- 每次响应带一个 `reqId`，客户端上报曝光、点击时原样带回，样本拼接和实验分析都靠它串起来

一次请求可以多算一些：重排出 30 条，返回 10 条，剩下 20 条放进 `rec:buf:{uid}`（TTL 5 分钟），下一次上滑直接取。好处是省掉两次完整计算，代价是用户在这几分钟里的新兴趣反映不出来；用户有点击或「不感兴趣」时清空缓冲区重算。

### 3、超时与降级

| 故障 | 降级做法 | 用户感知 |
|------|----------|----------|
| 某一路召回超时 | 该路返回空，其他路补位 | 几乎无感 |
| 特征服务慢 | 缺失的特征用默认值（训练时就要按同样的默认值处理） | 排序略差 |
| 精排超时或熔断 | 按粗排分数排序 | 排序变差，仍有个性化 |
| 召回全部失败 | 读本机内存里的热门兜底列表 | 不个性化，但不白屏 |
| 编排服务整体不可用 | 网关返回用户上一次成功的结果缓存，或静态热门 | 内容重复，但能看 |

- 精排服务 P99 持续升高时，靠熔断器直接跳过远程调用，而不是每个请求都等满 60 ms；熔断参数见 [熔断](/high-avail/5_circuit_breaking)，开关和分级做法见 [降级](/high-avail/6_degradation)
- 降级必须打点：日志里记 `degraded=true`，监控上看降级率；否则「推荐效果下降」查半天才发现是精排一直在超时
- 降级产生的曝光不进训练样本，或单独标记，避免模型学到降级时的排序

---

## 三、召回：协同过滤、内容相似、热门与兜底

召回的目标是「不漏」：多路各取一部分，每一路解决一种「为什么推荐给你」。

### 1、协同过滤（ItemCF）

「买了 A 的人也买了 B」。离线每天用 [Spark](/big-data/3_spark) 计算物品两两相似度，常用共现归一化：两个物品被同一批用户交互的人数，除以各自交互人数乘积的平方根，并对特别活跃的用户降权。每个物品只保留最相似的 100 个，写入在线存储。

在线召回时，取用户最近点击的 20 个物品作为「触发物品」，查它们的相似列表，按相似度乘时间衰减累加：

```java
public List<Candidate> recall(UserContext user) {
    List<Long> triggers = user.recentClicks(20);                   // 最近点击，越新权重越高
    List<byte[]> lists = i2iStore.multiGet(triggers);              // 一次批量读取 20 个相似列表
    Map<Long, Double> score = new HashMap<>();
    for (int t = 0; t < triggers.size(); t++) {
        double decay = Math.pow(0.9, t);                           // 第 t 新的触发物品
        for (I2iEntry e : I2iCodec.decode(lists.get(t))) {         // [itemId, sim] 紧凑编码
            score.merge(e.itemId(), e.sim() * decay, Double::sum);
        }
    }
    return Candidate.topN(score, quota(), "i2i");                  // 配额由实验平台下发
}
```

- 相似表是离线生成的只读数据，用紧凑二进制（每条 8 字节 ID + 4 字节分数）存成一个 String，比 ZSet 省数倍内存，见第八节估算
- 用户的「最近点击」由近线链路维护（`LPUSH` + `LTRIM` 保留 50 条），用户刚点过的物品，下一次刷新就能作为触发物品，这是推荐「实时反馈」最便宜的来源

### 2、内容相似与向量召回

- **标签倒排**：物品按类目、标签、作者建倒排 `rec:tag:{tagId}`（ZSet，score 为近期热度），用户画像里的兴趣标签各取若干条。规则简单、可解释，新物品发布即可被召回
- **向量召回**：离线训练双塔模型，物品塔产出物品向量，建 ANN 索引（HNSW 等）；在线用用户塔把用户特征算成一个向量，查最近的 K 个物品。索引原理与选型见 [向量数据库](/ai/4_core_tech/1_vector_db)，用搜索引擎承载向量检索见 [搜索数据库 · 向量与混合检索](/nosql/13_search_db#三、向量与混合检索)
- **文本向量**：新物品没有交互数据，可以用标题、描述的文本向量做「内容相似」召回，生成方式见 [Embedding 向量化](/ai/4_core_tech/0_embedding)

工程上要注意几点：

- **过滤条件放进检索里**：只召回「在售、本站点」的物品时，先取 Top 500 再过滤可能只剩几十个，要用引擎自带的过滤检索，或适当放大 K，原因见 [向量数据库 · 过滤检索的陷阱](/ai/4_core_tech/1_vector_db#_5、过滤检索的陷阱)
- **索引更新**：每天全量重建一次（模型更新后物品向量全变），用别名切换新旧索引；白天新发布的物品由近线任务增量写入
- **用户向量和物品向量必须来自同一版模型**：模型升级时先建好新索引，再切用户塔版本，两者同时切换，否则距离没有意义

### 3、热门与兜底

- **热门召回**：Flink 按类目、地域统计近 1 小时的点击，写入 `rec:hot:{cat}` ZSet，按衰减后的热度排序，做法同 [排行榜](./14_rank_system)；新用户和兴趣稀疏的用户主要靠它
- **兜底列表**：每个编排实例在内存里缓存一份全站热门（几百条），每分钟刷新一次；所有召回都失败时直接用它，不依赖任何远程调用

### 4、多路合并

| 召回路 | 配额 | 超时 | 说明 |
|--------|------|------|------|
| ItemCF | 800 | 30 ms | 主力，依赖最近点击 |
| 向量 | 600 | 30 ms | 泛化好，能召回没共现过的物品 |
| 标签倒排 | 300 | 20 ms | 可解释，覆盖新物品 |
| 热门 | 200 | 10 ms | 兜底与新用户 |
| 新内容池 | 100 | 10 ms | 冷启动保量，见第六节 |

合并时按物品 ID 去重，保留所有命中的召回路（`src` 记第一个，特征里记命中路数），配额由实验平台下发，调整配额本身也是一个实验。

---

## 四、特征与样本

### 1、特征分类

| 类别 | 例子 | 更新频率 | 存放 |
|------|------|----------|------|
| 用户静态 | 年龄段、常驻城市、长期兴趣标签 | 天级（离线） | KV / Redis Hash `uf:{uid}` |
| 用户实时 | 最近 50 次点击、近 30 分钟各类目点击数 | 秒级（近线） | Redis |
| 物品静态 | 类目、价格段、作者、上架天数 | 天级或变更时 | 编排服务本地缓存 + Redis |
| 物品实时 | 近 1 小时曝光、点击、平滑后 CTR | 分钟级（近线） | Redis，本地缓存 10–30 秒 |
| 上下文 | 时段、设备、网络、请求场景 | 请求时 | 请求参数 |

物品特征被所有用户共用，一次请求要读 500 个物品，必须走进程内缓存（Caffeine 之类，TTL 几十秒），否则 Redis 的读量是请求量的 500 倍，见第八节；多级缓存的设计见 [缓存架构设计](/high-con/3_cache_architecture)。

### 2、实时特征怎么算

客户端上报的曝光、点击进入 Kafka（按用户 ID 分区，同一用户的事件有序），由 Flink 计算后写回在线存储。物品近 1 小时 CTR 用 5 分钟滑动一次的窗口：

```sql
INSERT INTO item_rt_stat
SELECT item_id,
       window_end,
       SUM(CASE WHEN event = 'impression' THEN 1 ELSE 0 END) AS imp,
       SUM(CASE WHEN event = 'click' THEN 1 ELSE 0 END)      AS clk
FROM TABLE(
    HOP(TABLE user_event, DESCRIPTOR(event_time), INTERVAL '5' MINUTES, INTERVAL '1' HOUR))
GROUP BY item_id, window_start, window_end;
```

- 写入在线存储时做**平滑**：`ctr = (clk + 1) / (imp + 20)`，相当于先验 CTR 5%；曝光只有 3 次、点了 1 次的物品不会算出 33% 的 CTR 排到最前面
- 用户维度的「最近点击序列」用 Keyed State 维护，状态要设 TTL，否则不活跃用户的状态会一直增长；窗口与水位线见 [时间、水位线与窗口](/flink/3_time_window)，状态见 [状态与容错](/flink/4_state_checkpoint)

### 3、离线与在线特征一致

模型离线 AUC 涨了，上线 CTR 却不涨，最常见的原因是**训练和线上用的特征不是一回事**：

| 不一致的来源 | 例子 | 对策 |
|--------------|------|------|
| 两套代码 | 离线 Spark 算「近 7 天点击数」按自然日，线上 Flink 按滑动 7×24 小时 | 一份特征定义，离线和在线由同一套代码或 DSL 生成 |
| 取值时刻（穿越） | 训练样本拼接时用了点击之后才更新的特征，模型「看到了答案」 | 按曝光时刻做 point-in-time 关联，只取当时已存在的特征值 |
| 默认值 | 线上缺失填 0，离线缺失填均值 | 默认值写进特征定义 |
| 数据延迟 | 离线用 T+1 的完整数据，线上近线特征有几分钟延迟 | 训练时模拟同样的延迟，或直接用线上快照 |

两种工程做法，规模大了通常两者都用：

- **特征平台（feature store）**：统一管理特征定义，离线存储供训练做 point-in-time 关联，在线存储供低延迟读取，开源实现如 Feast
- **特征快照**：线上打分时把这次实际用到的特征值原样记下来（按 `reqId + itemId`），训练直接用快照拼标签。最可靠，因为训练用的就是线上看到的值；代价是日志量大，只记最终下发的那一页，未下发的候选按比例采样

### 4、样本拼接：曝光与点击

- **曝光以客户端为准**：服务端返回的 10 条不等于用户看到了 10 条，只滑过前 3 条的话，后 7 条当负样本会把模型带偏；服务端的「下发日志」只用于去重和特征快照
- **用 Flink 做区间关联**：曝光表、点击表都带 `req_id`、`user_id`、`item_id` 和事件时间（定义水位线），曝光后 30 分钟内有点击记为正样本，窗口关闭仍没有点击记为负样本；点击先按 `req_id + item_id` 去重

```sql
SELECT i.req_id, i.user_id, i.item_id, i.pos, i.exp_ids,
       CASE WHEN c.item_id IS NULL THEN 0 ELSE 1 END AS label
FROM impression_log i
LEFT JOIN click_dedup c
  ON i.req_id = c.req_id AND i.item_id = c.item_id
 AND c.event_time BETWEEN i.event_time AND i.event_time + INTERVAL '30' MINUTE;
```

- 窗口越长，样本越准但产出越晚；下单、付款这类转化目标可能晚几小时到几天，通常单独建延迟标签的样本流，或先按负样本发出、等转化到达后再补一条修正样本
- 双流关联的写法和状态清理见 [时间、水位线与窗口 · 双流 Join](/flink/3_time_window#七、双流-join)，样本最终写入数仓或数据湖供训练读取

---

## 五、去重与打散

### 1、要过滤什么

| 过滤 | 时间范围 | 数据来源 |
|------|----------|----------|
| 已曝光 | 近 7–14 天 | 客户端曝光日志 |
| 已下发未曝光 | 近 30 分钟 | 服务端下发日志，防止曝光日志延迟几秒时下一页又出现同一条 |
| 不感兴趣、拉黑作者 | 长期 | 用户操作，写库并同步缓存 |
| 已购买（部分品类） | 按品类 | 订单事件 |
| 下架、审核不通过 | 实时 | 物品状态，查本地缓存的物品特征 |

### 2、曝光记录用什么存

| 做法 | 精确 | 每用户占用（700 条/周） | 适合 |
|------|------|------------------------|------|
| Redis Set | 精确 | 几十 KB | 量小、要精确 |
| 最近 N 个 ID 的列表 | 精确，但只保留最近 N 条 | 约 5.6 KB（8 字节 × 700） | 时间窗口短 |
| 布隆过滤器 | 有误判（把没看过的当成看过） | 约 1.2 KB（1% 误判率） | 量大、可容忍少量误判 |
| 位图（Roaring） | 精确 | 视 ID 分布而定 | 物品 ID 已映射成连续整数 |

推荐场景能接受布隆过滤器的误判：误判的后果只是 1% 没看过的物品被当成看过、少一个候选，而不是重复推荐。反过来不行：布隆过滤器说「没看过」一定没看过，所以不会漏掉去重。

### 3、按周滚动的布隆过滤器

布隆过滤器不能删除元素，也就无法让「7 天前的曝光」过期。做法是**按周分片滚动**：每个用户两个过滤器（本周、上周），查询时两个都查，写入只写本周，上周的 key 自然过期，实际过滤窗口为 7–14 天。

Redis 8 起内置布隆过滤器（之前需要加载 RedisBloom 模块），写入用 `BF.INSERT` 在 key 不存在时按指定容量创建：

```bash
# 曝光消费者：批量写入本周的过滤器；{1001} 是 hash tag，保证同一用户的 key 在同一个槽
BF.INSERT rec:seen:{1001}:w49 CAPACITY 1000 ERROR 0.01 ITEMS 90231 77102 66810
EXPIRE rec:seen:{1001}:w49 1296000          # 15 天

# 编排服务：对本周、上周两个 key 各执行一次 BF.MEXISTS，任一返回 1 即视为看过
BF.MEXISTS rec:seen:{1001}:w49 90231 55120 66810
```

两个 key 带同一个 hash tag，可以放进一个 Lua 脚本一次往返查完；`BF.MEXISTS` 对不存在的 key 返回全 0，新用户无需特殊处理。

规模更大时，把过滤计算挪到编排服务：过滤器序列化成字节串存进 KV（每个约 1.2 KB），请求时一次 `MGET` 读回两个，在本机内存里判断 1500 个候选（Guava 的 `BloomFilter` 自带 `writeTo` / `readFrom` 序列化）。Redis 只承担一次读，CPU 消耗随编排服务水平扩展；写入由按用户分区的 Kafka 消费者做读改写，同一用户只有一个写入方，不会互相覆盖。

布隆过滤器的容量与误判率换算、Redisson 用法见 [Redis 典型应用场景 · 布隆过滤器](/cache/4_redis_scenario#二、布隆过滤器)。

### 4、同类目打散

精排只看单个物品的分数，排出来经常是同一类目、同一作者扎堆。重排阶段按规则打散：**任意连续 4 个位置里，同一类目最多 2 个**。

```java
/** 贪心打散：按分数从高到低挑，违反窗口约束的先跳过；都不满足时放宽，取分数最高的 */
static List<Candidate> scatter(List<Candidate> ranked, int window, int maxSame, int size) {
    List<Candidate> result = new ArrayList<>(size);
    LinkedList<Candidate> pending = new LinkedList<>(ranked);
    while (result.size() < size && !pending.isEmpty()) {
        Candidate pick = null;
        for (Iterator<Candidate> it = pending.iterator(); it.hasNext(); ) {
            Candidate c = it.next();
            if (countInTail(result, window - 1, c.category()) < maxSame) {
                pick = c;
                it.remove();
                break;
            }
        }
        result.add(pick != null ? pick : pending.removeFirst());
    }
    return result;
}

/** result 末尾 n 个里，属于 category 的个数 */
static long countInTail(List<Candidate> result, int n, int category) {
    return result.subList(Math.max(0, result.size() - n), result.size()).stream()
            .filter(c -> c.category() == category).count();
}
```

- 同样的窗口规则可以叠加多个维度（类目、作者、价格段），规则和参数放在配置里，不改代码
- 运营强插（固定位置的活动位、广告位）在打散之后插入，并记录 `src=ops`，分析效果时与算法结果分开统计
- 更精细的多样性做法（如 MMR，按「分数减去与已选物品的相似度」挑选）也放在重排里，计算量只与一页的候选数有关

---

## 六、冷启动

### 1、新用户

新用户没有行为，个性化召回几乎全空，要尽快拿到第一批信号：

- **用已有的上下文**：设备、地域、安装渠道（投放广告的素材本身就说明了兴趣）、注册时选的兴趣标签，按这些维度分人群出热门
- **第一屏偏探索**：类目覆盖面广一些，每个类目放一两个当前人群里点击率最高的，看用户点哪个
- **实时反馈接得上**：用户第一次点击后几秒内，「最近点击」就进入 Redis，下一次刷新 ItemCF 召回就有触发物品；新用户的体验好坏，很大程度上取决于近线链路的延迟

### 2、新内容

新内容没有点击数据，ItemCF 和精排模型都不会给它机会。常见做法是**流量池保量**：

| 阶段 | 曝光配额 | 晋级条件 |
|------|----------|----------|
| 初始池 | 500 次 | 平滑 CTR 高于同类目中位数 |
| 二级池 | 5000 次 | 平滑 CTR、完播率或加购率高于同类目 70 分位 |
| 常规 | 不再保量 | 进入 i2i、向量索引，按正常排序竞争 |

- 新内容池用 ZSet `rec:newpool:{cat}`，score 是剩余配额；召回时 `ZRANDMEMBER` 随机取若干条，固定占每页 1 条左右的位置；曝光消费者 `ZINCRBY -1` 扣减，定时任务用 `ZREMRANGEBYSCORE ... -inf 0` 移出配额用完的，并按 CTR 决定晋级还是结束
- 召回方式用标签倒排和文本向量，它们只依赖内容本身，发布即可用
- 质量门槛放在入池之前：审核不通过、标题党识别、低质量模型打分不及格的内容不进池
- 更系统的做法是多臂老虎机（Bandit），按「当前估计值 + 不确定性」分配探索流量，曝光越少的物品不确定性越大、越容易被选中

---

## 七、效果评估与 A/B 实验

### 1、指标

| 类型 | 指标 | 用途 |
|------|------|------|
| 离线 | AUC、GAUC（按用户分组的 AUC）、召回率@K | 模型能否上线做实验的门槛，不能代替线上结论 |
| 在线核心 | 人均点击、人均时长、转化率、GMV | 实验结论以它为准 |
| 在线过程 | CTR、曝光深度、负反馈率 | 解释核心指标为什么变 |
| 护栏 | 接口 P99、错误率、降级率、类目覆盖率 | 不能为了 CTR 牺牲稳定性和多样性 |

CTR 单独看容易被误导：把标题党排前面 CTR 会涨，人均时长和留存可能在跌，所以核心指标要以用户为单位来看。

### 2、分桶

同一个用户在实验期间必须稳定落在同一组。做法是按用户 ID 哈希分 1000 个桶，再把桶区间分配给实验组；按 Google 的分层实验思路，召回、精排、重排各是一层，**同一层内实验互斥，不同层之间正交**（每层用不同的盐重新哈希），这样多个团队可以同时做实验：

```java
/** 桶号：同一用户、同一层固定；不同层的盐不同，分桶互相独立 */
static int bucket(long userId, String layer) {
    long h = Hashing.murmur3_128().hashString(userId + ":" + layer, StandardCharsets.UTF_8).asLong();
    return (int) Math.floorMod(h, 1000L);
}
```

```yaml
layers:
  - name: rank                    # 精排层
    experiments:
      - id: rank_v42              # 实验组：桶 0–49，5% 流量
        buckets: [0, 49]
        params: { model: ctr_v42 }
      - id: rank_base             # 对照组：同样 5%，参数等于线上
        buckets: [50, 99]
        params: { model: ctr_v41 }
    default: { model: ctr_v41 }   # 其余 90% 流量
```

- 实验配置放配置中心，编排服务在请求开始时算出每层的分组，把 `expIds` 写进响应和曝光日志
- 对照组要与实验组同样大小、同时开始，不要拿「其余全部流量」做对照；新模型可以先暗发布（影子打分不返回），确认延迟和资源，做法见 [发布策略 · 功能开关与暗发布](/devops/7_release_strategy#六、功能开关与暗发布)
- 曝光、点击日志带着 `exp_ids` 进入 [ClickHouse](/nosql/6_clickhouse) 这类 OLAP 库，按实验组聚合人均点击、CTR 等指标，用 `has(exp_ids, 'rank_v42')` 区分组别

### 3、置信

- **样本量**：每组所需样本约为 `16 × σ² ÷ δ²`（显著性 0.05、功效 80%）。CTR 5%、想检测 2% 的相对提升（绝对值 0.001）：16 × 0.05 × 0.95 ÷ 0.001² ≈ 76 万次曝光；同一用户的多次曝光相关，实际需要的更多，这也是 5% 流量要跑一两周的原因
- **按用户算方差**：分流单位是用户，CTR 却是按曝光算的比率，直接当独立样本算方差会低估，结论显得「很显著」；用人均指标，或用 delta method 计算比率指标的方差
- **先做 AA 实验**：两组参数完全一样，指标应无显著差异，用来验证分桶和埋点；正式实验中两组用户数比例明显偏离配置（SRM，用卡方检验）时，结论作废先查原因
- **至少跑满一周**：覆盖工作日和周末；新模型上线初期有新奇效应，前几天的提升往往会回落。同时看多个指标时总有几个「显著」是偶然的，核心指标要事先定好

---

## 八、容量估算

假设 **DAU 1 亿**，人均每天 10 次推荐请求、每次返回 10 条；物品池 1000 万；峰值按均值的 3 倍；单实例能力均为假设值，以压测为准。

**请求**：10 亿 ÷ 86,400 ≈ 11,574 次/秒，峰值约 3.5 万次/秒。

**精排**：每次 500 个候选，峰值 3.5 万 × 500 = 1,750 万次物品打分/秒；设单个模型服务实例每秒打 10 万个，约 175 个实例，加 50% 冗余约 260 个。精排是整条链路最贵的部分，候选数从 500 减到 300，机器直接省 40%，这是粗排存在的意义。

**物品特征**：峰值 1,750 万次物品特征读取/秒，如果全走 Redis，按单分片 10 万次/秒要 175 个分片；本地缓存命中 95% 后剩约 87.5 万次/秒，约 9 个分片。物品特征必须有进程内缓存，原因就在这里。

**曝光过滤**：每次请求 `MGET` 两个约 1.2 KB 的过滤器，峰值 3.5 万次/秒、网络约 84 MB/s；判断在编排服务本地做。存储按 1 亿用户 × 2 个 × 1.2 KB ≈ 2.4 × 10¹¹ B ≈ 240 GB，按单分片 25 GB 约 10 个分片。

**曝光写入**：10 亿 × 10 = 100 亿次曝光/天，平均约 11.6 万次/秒，峰值约 35 万次/秒；Kafka 按用户分区，消费者按用户合并一批后再写过滤器。

**召回数据**：

| 数据 | 计算 | 结果 |
|------|------|------|
| i2i 相似表 | 1000 万 × 100 个 × 12 B | 1.2 × 10¹⁰ B ≈ 12 GB（紧凑编码；用 ZSet 会大几倍） |
| 物品向量 | 1000 万 × 128 维 × 4 B | 5.12 × 10⁹ B ≈ 5.1 GB |
| HNSW 图（M = 16） | 底层每个点约 32 个邻居 × 4 B = 128 B，× 1000 万 | 约 1.3 GB，索引合计约 6.4 GB，每个副本整份放内存 |
| 向量检索副本 | 峰值 3.5 万次/秒，设单副本 5000 次/秒 | 7 个，加冗余约 10 个 |

**日志**：曝光日志每条约 200 B，100 亿 × 200 B = 2 TB/天；特征快照只记下发的物品，每条约 1 KB，10 TB/天，压缩到约 1/5 后 2 TB/天，保留 30 天约 60 TB。快照写入 Kafka 的平均带宽约 10¹³ B ÷ 86,400 ≈ 116 MB/s（压缩前），峰值约 350 MB/s，要单独的 Topic 和足够的分区。容量推算方法见 [容量评估与规划](/high-con/8_capacity_planning)。

---

## 小结

- 推荐是分层漏斗：召回求不漏、粗排减量、精排求准、重排管多样性和业务规则；每段有独立延迟预算和超时，越贵的模型只算越少的候选
- 编排服务无状态，多路召回并行、单路失败返回空；精排超时用粗排分数，全部失败用本机兜底列表，降级要打点、降级样本不进训练
- 召回多路互补：ItemCF 接实时点击、向量召回负责泛化、标签倒排和热门覆盖新内容与新用户；离线数据用紧凑编码，向量索引和用户塔同版本切换
- 特征一致靠一份特征定义加 point-in-time 关联，或直接记录线上特征快照；样本以客户端曝光为准，Flink 区间关联点击打标签
- 已曝光去重用按周滚动的布隆过滤器，误判只会少推不会重推；量大时把判断挪到编排服务本地，重排用窗口规则打散
- 冷启动：新用户靠上下文和快速的实时反馈，新内容靠流量池保量与逐级晋级
- A/B 实验按用户分桶、分层正交，对照组等量；先 AA、查 SRM、按用户算方差、至少跑满一周

## 参考资料

- Covington, Adams, Sargin. Deep Neural Networks for YouTube Recommendations（RecSys 2016，候选生成与排序两阶段）：[https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/](https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/)
- Linden, Smith, York. Amazon.com Recommendations: Item-to-Item Collaborative Filtering（IEEE Internet Computing 2003）：[https://doi.org/10.1109/MIC.2003.1167344](https://doi.org/10.1109/MIC.2003.1167344)
- Tang et al. Overlapping Experiment Infrastructure: More, Better, Faster Experimentation（KDD 2010，分层实验）：[https://research.google/pubs/overlapping-experiment-infrastructure-more-better-faster-experimentation/](https://research.google/pubs/overlapping-experiment-infrastructure-more-better-faster-experimentation/)
- Kohavi, Tang, Xu. Trustworthy Online Controlled Experiments：[https://experimentguide.com/](https://experimentguide.com/)
- Feast 文档（离线 / 在线存储与 point-in-time 关联）：[https://docs.feast.dev/](https://docs.feast.dev/)
- Redis Bloom filter：[https://redis.io/docs/latest/develop/data-types/probabilistic/bloom-filter/](https://redis.io/docs/latest/develop/data-types/probabilistic/bloom-filter/)
- Elasticsearch kNN search：[https://www.elastic.co/docs/solutions/search/vector/knn](https://www.elastic.co/docs/solutions/search/vector/knn)

> 下一篇：[短链接](./21_shorturl) —— 短码生成与 Base62、哈希冲突、ID 混淆、存储与缓存、跳转状态码、点击统计、高可用、容量估算
