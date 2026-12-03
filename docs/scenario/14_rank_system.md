---
description: ZSet 实时榜、日周月榜、同分先到先得、历史归档、分片合并与头部榜、容量估算
---

# 排行榜

> 前置阅读：[Redis 基础](/cache/1_redis_base)、[Redis 典型应用场景](/cache/4_redis_scenario)

排行榜是 Redis ZSet 最典型的落地场景。本篇讲实时榜与周期榜、同分排序、历史归档与超大榜单，基线为 Redis 8。

---

## 一、需求与挑战

### 1、功能范围

| 功能 | 要求 |
|------|------|
| 实时榜 | 加分后立即反映到排名，查询 Top N、我的名次与前后名次 |
| 周期榜 | 日榜、周榜、月榜按业务时区切换，历史榜单可查 |
| 同分排序 | 分数相同时先达到的排前面 |

### 2、挑战

| 挑战 | 说明 |
|------|------|
| 排名计算 | 按数据库 `ORDER BY` 实时排名代价太高，需要有序结构直接给出名次 |
| 同分排序 | ZSet 同分按 member 字典序，时间编码进 score 又受双精度精度限制 |
| 大 key | 亿级用户的总榜是一个大 key，只能落在一个槽上 |
| 读写热点 | Top N 被高频读取，活动期间同一个榜单被高频加分 |

---

## 二、整体架构

| 组件 | 职责 |
|------|------|
| 榜单服务 | Redis ZSet 维护总榜与日 / 周 / 月榜，提供 Top N、名次、前后名次查询 |
| 同步链路 | 积分事务提交后更新榜单；要求严格一致时改走本地消息表 + MQ |
| 归档任务 | 周期榜过期前把头部快照写入 MySQL 历史表 |
| 对账任务 | 按流水重算榜单修正 Redis |

积分是事实来源，榜单是由积分变更驱动的派生数据：榜单出错可以按流水重算，余额出错则只能靠流水追查。积分账户、流水与批次，以及积分事务提交后怎么更新榜单，见 [积分系统](./14_points)。

---

## 三、实时排行榜

示例基于 Redis 7.x / 8.x 与 Spring Data Redis（`redis` 指 `StringRedisTemplate`）。

ZSet 的命令与底层结构（跳表 + listpack）见 [Redis 基础](/cache/1_redis_base)。

### 1、命令速查

Redis 6.2 起 `ZRANGE` 统一了按排名、按分数、正序倒序的查询，`ZREVRANGE`、`ZREVRANGEBYSCORE` 已标记为废弃（仍可用）：

```bash
ZINCRBY rank:global 100 "1001"                  # 加分，原子操作
ZRANGE  rank:global 0 9 REV WITHSCORES          # Top 10（按排名倒序）
ZRANGE  rank:global +inf 1000 BYSCORE REV LIMIT 0 10 WITHSCORES   # 1000 分以上前 10 名
ZREVRANK rank:global "1001"                     # 我的名次（0 开始）
ZSCORE  rank:global "1001"                      # 我的分数
```

member 直接存用户 ID，不加 `user:` 前缀，省内存也省解析。

### 2、Top N 与我的排名

```java
public record RankItem(long userId, long score, long rank) {}

public List<RankItem> topN(String key, int n) {
    Set<ZSetOperations.TypedTuple<String>> tuples =
            redis.opsForZSet().reverseRangeWithScores(key, 0, n - 1);
    if (tuples == null || tuples.isEmpty()) return List.of();

    List<RankItem> result = new ArrayList<>(tuples.size());
    long rank = 1;
    for (ZSetOperations.TypedTuple<String> t : tuples) {        // 返回的 Set 保持 Redis 的顺序
        result.add(new RankItem(Long.parseLong(t.getValue()), t.getScore().longValue(), rank++));
    }
    return result;
}

public long myRank(String key, long userId) {
    Long rank = redis.opsForZSet().reverseRank(key, String.valueOf(userId));
    return rank == null ? -1 : rank + 1;                         // 未上榜返回 -1
}
```

### 3、我的前后名次

```java
public List<RankItem> neighbors(String key, long userId, int range) {
    Long myRank = redis.opsForZSet().reverseRank(key, String.valueOf(userId));
    if (myRank == null) return List.of();

    long start = Math.max(0, myRank - range);
    Set<ZSetOperations.TypedTuple<String>> tuples =
            redis.opsForZSet().reverseRangeWithScores(key, start, myRank + range);

    List<RankItem> result = new ArrayList<>();
    long rank = start + 1;
    for (ZSetOperations.TypedTuple<String> t : tuples) {
        result.add(new RankItem(Long.parseLong(t.getValue()), t.getScore().longValue(), rank++));
    }
    return result;
}
```

---

## 四、分时段榜单

### 1、key 设计与过期时间

用不同 key 隔离时段，过期时间用**绝对时间** `EXPIREAT`（周期结束 + 保留天数）。同一个绝对时间重复设置不会把 TTL 往后推，所以可以和加分放在同一个管道里：

```java
private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");   // 榜单按业务时区切日

public void addScore(long userId, long delta) {
    LocalDate today = LocalDate.now(ZONE);
    String member = String.valueOf(userId);
    Map<String, Instant> boards = Map.of(
            "rank:daily:" + today,                         expireAt(today.plusDays(1), 3),
            "rank:weekly:" + today.with(DayOfWeek.MONDAY), expireAt(today.with(DayOfWeek.MONDAY).plusWeeks(1), 30),
            "rank:monthly:" + YearMonth.from(today),       expireAt(today.withDayOfMonth(1).plusMonths(1), 90));

    redis.executePipelined((RedisCallback<Object>) conn -> {
        byte[] m = member.getBytes(StandardCharsets.UTF_8);
        conn.zSetCommands().zIncrBy("rank:global".getBytes(StandardCharsets.UTF_8), delta, m);
        boards.forEach((key, at) -> {
            byte[] k = key.getBytes(StandardCharsets.UTF_8);
            conn.zSetCommands().zIncrBy(k, delta, m);
            conn.keyCommands().expireAt(k, at.getEpochSecond());
        });
        return null;
    });
}

private Instant expireAt(LocalDate periodEnd, int keepDays) {
    return periodEnd.plusDays(keepDays).atStartOfDay(ZONE).toInstant();
}
```

- 周榜 key 用当周周一的日期，避免 ISO 周号跨年时的歧义
- 管道不是事务，中途失败可能只加了部分榜单；榜单允许最终一致时，由对账任务按流水重算兜底，见 [积分系统](./14_points#三、积分与榜单的一致性)

### 2、历史归档

实时榜在 Redis，历史快照定时归档到 MySQL：

```java
// 由 XXL-JOB / ShedLock 等分布式调度触发，保证同一时刻只有一个实例执行
public void archiveDaily(LocalDate day) {
    Set<ZSetOperations.TypedTuple<String>> top =
            redis.opsForZSet().reverseRangeWithScores("rank:daily:" + day, 0, 99);
    rankHistoryMapper.batchUpsert(day, "DAILY", top);   // 唯一键 (rank_date, rank_type, user_id)，重跑不重复
}
```

归档发生在日榜过期之前（上面日榜保留 3 天），任务失败可以重跑。调度框架的对比见 [分布式调度](/distributed/7_job_scheduler)。

---

## 五、同分时先到先得

ZSet 同分时按 member 字典序排列，业务通常要求「先达到该分数的人排前面」，做法是把时间编码进 score。

**精度限制**：score 是 IEEE 754 双精度浮点数，只能精确表示 2^53（约 9.007 × 10^15）以内的整数。常见写法 `分数 × 10^10 + (Long.MAX_VALUE - 毫秒时间戳)` 的结果约 9.2 × 10^18，时间部分在舍入中丢失，同分排序并不生效。

**正确做法**：让组合值始终小于 2^53。以一个持续 30 天的活动为例，时间部分用「距活动开始的秒数」，7 位就够：

- `score = 积分 × 10^7 + (10^7 - 1 - 距活动开始秒数)`，越早达到，时间部分越大，排名越靠前
- 积分上限约 9 × 10^8，解码时 `积分 = floor(score / 10^7)`
- 若用 10 位的 Unix 秒做时间部分，积分上限会降到约 90 万，需按业务评估

加分时时间部分要换成「本次更新的时间」，`ZINCRBY` 做不到，用 Lua 读改写：

```lua
-- KEYS[1] 榜单  ARGV[1] userId  ARGV[2] 本次加分  ARGV[3] 距活动开始秒数
local cur = redis.call('ZSCORE', KEYS[1], ARGV[1])
local pts = 0
if cur then pts = math.floor(tonumber(cur) / 1e7) end
pts = pts + tonumber(ARGV[2])
local score = pts * 1e7 + (1e7 - 1 - tonumber(ARGV[3]))
-- Lua 数字默认按 %.14g 转字符串会丢精度，必须显式格式化为整数
redis.call('ZADD', KEYS[1], string.format('%.0f', score), ARGV[1])
return pts
```

不想改 score 时也可以只存积分，在应用层对同分的少量用户按「达到时间」二次排序（达到时间另存一个 Hash）。

---

## 六、超大榜单

### 1、单 key 的边界

一个 ZSet 可以存上亿成员，但它是一个**大 key**：

- 在 Redis Cluster 中整个 key 只能落在一个槽上，无法拆到多个节点
- 删除或过期时释放内存可能阻塞主线程，删除用 `UNLINK`，并开启 `lazyfree-lazy-expire` 等惰性释放参数
- 大 key 与热 key 的治理见 [Redis 实战](/cache/5_redis_practice) 和 [热点问题](/high-con/6_hotspot)

### 2、分片与合并

按 userId 取模分到多个 ZSet（如 `rank:global:{0..99}`）后：

- **Top N**：每个分片取 Top N，在应用层归并取前 N；N 很小时开销可控
- **我的名次**：不再是单 key 的 O(log N)，而是对每个分片执行 `ZCOUNT key (myScore +inf` 再求和，再加上同分处理；分片越多越慢
- 只关心头部时，更省事的做法是只维护一个**头部榜**（比如只保留分数超过门槛的用户），其余用户显示「未上榜」或区间名次

### 3、读多写多

Top N 是典型的读热点，在应用里用 [Caffeine](/cache/7_caffeine) 缓存 1 到 5 秒即可挡掉大部分读请求；写热点（同一个榜单每秒数十万次加分）可以先在本地按用户聚合几百毫秒再批量 `ZINCRBY`。

---

## 七、容量估算

假设**注册用户 1 亿**都在总榜上，**日活 1,000 万**，人均每天积分变更 5 次，峰值是均值的 10 倍；1 KB = 1024 B。

**写入**：每天 10,000,000 × 5 = 5,000 万次积分变更，平均 50,000,000 ÷ 86,400 ≈ 579 次/秒，峰值约 5,800 次/秒。

**Redis 命令**：每次加分一个管道 7 条命令（总榜 `ZINCRBY` + 日 / 周 / 月榜各一次 `ZINCRBY` 与 `EXPIREAT`），峰值 5,800 × 7 ≈ 4 万条/秒，分散在 4 个 key 上，单个 key 每秒约 5,800 到 11,600 次操作，单分片足够。活动期间同一个榜单每秒数十万次加分时，才需要上文的本地聚合后批量 `ZINCRBY`。

**ZSet 内存**：按每个成员约 100 B（跳表节点、字典项与 member 字符串）估算，总榜 100,000,000 × 100 B ≈ 9.3 GB，集中在一个槽上，是典型的大 key，这就是超大榜单要分片或只维护头部榜的原因；日榜 1,000 万成员约 0.93 GB，保留 3 天约 2.8 GB。

**MySQL**：积分账户、流水与批次的分库和存储估算见 [积分系统](./14_points#四、容量估算)。

**读取**：Top N 用本地缓存 1 到 5 秒，每个实例每个榜单每秒最多回源一次，读压力与 Top N 的访问量基本无关；我的名次是单 key 的 `ZREVRANK`，O(log N)。

单分片吞吐以压测为准，估算方法见 [容量评估与规划](/high-con/8_capacity_planning)。

---

## 小结

| 场景 | 方案 |
|------|------|
| 实时排名 | ZSet：`ZINCRBY` 加分，`ZRANGE ... REV` 取 Top N，`ZREVRANK` 查名次 |
| 日 / 周 / 月榜 | 每个时段一个 key，`EXPIREAT` 设绝对过期时间，管道一次写完 |
| 历史榜单 | 分布式调度在过期前归档到 MySQL，唯一键保证可重跑 |
| 同分先到先得 | 组合 score 必须小于 2^53，Lua 读改写更新时间部分 |
| 亿级用户 | 单 key 是大 key；分片后 Top N 归并、名次靠 `ZCOUNT` 求和，或只维护头部榜 |
| 积分驱动加分 | 积分是事实来源，提交后更新榜单 + 定时按流水对账，见 [积分系统](./14_points) |

## 参考资料

- ZRANGE：[https://redis.io/docs/latest/commands/zrange/](https://redis.io/docs/latest/commands/zrange/)
- ZADD：[https://redis.io/docs/latest/commands/zadd/](https://redis.io/docs/latest/commands/zadd/)
- ZINCRBY：[https://redis.io/docs/latest/commands/zincrby/](https://redis.io/docs/latest/commands/zincrby/)
- EXPIREAT：[https://redis.io/docs/latest/commands/expireat/](https://redis.io/docs/latest/commands/expireat/)
- Redis Lua API（Lua 与 Redis 类型转换）：[https://redis.io/docs/latest/develop/programmability/lua-api/](https://redis.io/docs/latest/develop/programmability/lua-api/)

> 下一篇：[积分系统](./14_points) —— 积分账户与单边流水、幂等增减、批次有效期与过期扣减、积分与榜单的一致性、容量估算
