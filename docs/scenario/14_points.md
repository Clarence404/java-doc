---
description: 积分账户与单边流水、幂等增减、批次有效期与过期扣减、积分与榜单的一致性、容量估算
---

# 积分系统

> 前置阅读：[排行榜](./14_rank_system)、[账户与记账](./10_account_ledger)、[幂等设计](/architecture/3_idempotence)

积分系统记录每个用户有多少积分、每一笔从哪来，是排行榜加分的事实来源。本篇讲积分账户与流水、幂等增减、批次有效期，以及积分与榜单的一致性，基线为 MySQL 8.4、Redis 8。

---

## 一、需求与挑战

积分账户要支持获取、消费、过期，余额不能为负，每一笔都有流水可对账，并且与榜单最终一致。积分账户用的是「余额加单边流水」的模型；通用的账户模型、冻结、热点账户与每天怎么对平见 [账户与记账](./10_account_ledger)，本篇只讲积分自己的部分。

### 1、挑战

| 挑战 | 说明 |
|------|------|
| 余额准确 | 重复请求、并发扣减都不能让余额出错 |
| 两边一致 | 余额在 MySQL、榜单在 Redis，没有共同的事务 |

### 2、整体架构

| 组件 | 职责 |
|------|------|
| 积分服务 | 积分账户、流水、批次都在 MySQL，余额变更与流水在同一个本地事务里 |
| 同步链路 | 积分事务提交后更新榜单；要求严格一致时改走本地消息表 + MQ |
| 对账任务 | 核对余额、批次剩余与流水合计，按流水重算榜单修正 Redis |

积分是事实来源，榜单是由积分变更驱动的派生数据：榜单出错可以按流水重算，余额出错则只能靠流水追查。

---

## 二、积分账户与流水

### 1、表设计

```sql
-- 积分账户：当前余额
CREATE TABLE point_account (
    user_id     BIGINT PRIMARY KEY,
    balance     BIGINT   NOT NULL DEFAULT 0,
    updated_at  DATETIME NOT NULL
);

-- 积分流水：只追加，不修改不删除
CREATE TABLE point_record (
    id            BIGINT PRIMARY KEY,
    user_id       BIGINT      NOT NULL,
    amount        BIGINT      NOT NULL,          -- 正数增加，负数扣减
    type          VARCHAR(32) NOT NULL,          -- ORDER / SIGN_IN / REDEEM / EXPIRE
    biz_id        VARCHAR(64) NOT NULL,          -- 业务单号
    balance_after BIGINT      NOT NULL,          -- 变更后余额，便于对账
    created_at    DATETIME    NOT NULL,
    UNIQUE KEY uk_biz (type, biz_id),            -- 幂等：同一笔业务只记一次
    KEY idx_user_time (user_id, created_at)
);
```

### 2、积分增减：幂等与并发

去重靠流水表的唯一键，和余额变更放在**同一个本地事务**里；余额用条件更新原子扣减，不需要先查再改，也不需要版本号重试：

```java
@Service
@RequiredArgsConstructor
public class PointService {

    private final PointTxService txService;

    public void change(PointCommand cmd) {
        try {
            txService.apply(cmd);
        } catch (DuplicateKeyException e) {
            // uk_biz 冲突：这笔业务已经处理过，整笔事务已回滚，按成功返回
        }
    }
}

@Service
@RequiredArgsConstructor
public class PointTxService {

    private final PointAccountMapper accountMapper;
    private final PointRecordMapper recordMapper;
    private final ApplicationEventPublisher publisher;

    @Transactional
    public void apply(PointCommand cmd) {
        int rows = cmd.amount() >= 0
                // INSERT INTO point_account ... ON DUPLICATE KEY UPDATE balance = balance + #{amount}：新用户也能加分
                ? accountMapper.upsertAdd(cmd.userId(), cmd.amount())
                // UPDATE point_account SET balance = balance - #{n} WHERE user_id = #{userId} AND balance >= #{n}
                : accountMapper.deduct(cmd.userId(), -cmd.amount());
        if (rows == 0) {
            throw new BizException("积分不足");
        }
        long balance = accountMapper.selectBalance(cmd.userId());   // 本事务持有行锁，读到的就是最新值
        recordMapper.insert(PointRecord.of(cmd, balance));          // 重复时抛 DuplicateKeyException，事务回滚
        publisher.publishEvent(new PointChangedEvent(cmd.userId(), cmd.amount(), cmd.type(), cmd.bizId()));
    }
}
```

为什么不是「先查流水是否存在再处理」：两个并发请求都会查到「不存在」，靠的仍是唯一键；不如直接以唯一键为准，冲突即回滚。幂等方案的完整对比见 [幂等设计](/architecture/3_idempotence)。

### 3、积分有效期

积分按批次记录获取时间，消费时按「先到期先扣」：

```sql
CREATE TABLE point_batch (
    id          BIGINT PRIMARY KEY,
    user_id     BIGINT   NOT NULL,
    amount      BIGINT   NOT NULL,         -- 批次原始积分
    remaining   BIGINT   NOT NULL,         -- 剩余可用
    expire_at   DATETIME NOT NULL,
    created_at  DATETIME NOT NULL,
    KEY idx_user_expire (user_id, expire_at)
);
```

- **扣减**：在上面 `apply` 的同一个事务里，`SELECT ... WHERE user_id = ? AND remaining > 0 AND expire_at > NOW() ORDER BY expire_at FOR UPDATE` 逐批扣 `remaining`，扣减总额必须等于账户余额的减少量，否则抛异常回滚
- **过期**：定时任务扫描已到期且 `remaining > 0` 的批次，每批一个事务：`remaining` 置 0、账户余额减去同样的数、写一条 `type = EXPIRE`、`biz_id = 批次 ID` 的负数流水；唯一键保证任务重跑不会重复扣
- **对账**：`point_account.balance` 应等于该用户未过期批次的 `remaining` 之和，也应等于流水 `amount` 之和

---

## 三、积分与榜单的一致性

积分余额在 MySQL，榜单在 Redis，两者不在一个事务里，要决定谁先谁后、丢了怎么补。下面的 `rankService.addScore` 就是 [排行榜](./14_rank_system#_1、key-设计与过期时间) 里一次写总榜与日 / 周 / 月榜的方法。

在事务里直接 `ZINCRBY` 的问题是：Redis 已经加分，事务却因唯一键冲突或其他异常回滚，榜单与余额就对不上。所以榜单在**提交后**更新：

```java
@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
public void onPointChanged(PointChangedEvent e) {
    rankService.addScore(e.userId(), e.amount());
}
```

- `AFTER_COMMIT` 是「至多一次」：提交后进程崩溃或 Redis 失败，这次加分会丢。榜单允许短暂偏差时，用定时对账兜底：按流水表重算当期榜单，与 Redis 对比后修正
- 榜单要求严格一致时，改用本地消息表：在同一事务里写一条消息，投递到 MQ 后由消费者加分；消费端用一个 Lua 脚本把「`SET bizKey NX EX` 去重标记 + `ZINCRBY`」原子执行（两个 key 用同一个哈希标签），避免重复消费重复加分。可靠消息的做法见 [消息队列基础](/messaging/1_basics)

---

## 四、容量估算

沿用 [排行榜](./14_rank_system#七、容量估算) 的口径：日活 1,000 万，人均每天积分变更 5 次，峰值约 5,800 次/秒。

**MySQL**：每次变更一个事务（账户 1 行 + 流水 1 行，扣减时另改若干批次行），峰值 5,800 事务/秒；按单库 3,000 事务/秒的经验值需要 2 个库，按 2 倍冗余取 4 个库，按 `user_id` 分库，账户、流水、批次同库。流水每行约 200 B，索引按 1.5 倍放大约 300 B，每天 50,000,000 × 300 B ≈ 14 GB，每年约 5 TB，按月归档。

单库 TPS 以压测为准，估算方法见 [容量评估与规划](/high-con/8_capacity_planning)。

---

## 小结

- 积分账户用「余额加单边流水」模型，通用的账户、冻结与对平见 [账户与记账](./10_account_ledger)
- 余额用条件更新原子扣减，流水唯一键去重，两者在同一个本地事务里，冲突即回滚、按成功返回
- 积分按批次先到期先扣，过期写负数流水，唯一键保证任务重跑不重复扣；余额应等于未过期批次剩余之和与流水合计
- 积分是事实来源、榜单是派生数据：提交后更新榜单 + 定时按流水对账；严格一致用本地消息表 + 消费端原子去重
- 账户、流水、批次按 `user_id` 同库分库，流水按月归档

## 参考资料

- ZINCRBY：[https://redis.io/docs/latest/commands/zincrby/](https://redis.io/docs/latest/commands/zincrby/)
- Spring Transaction-bound Events：[https://docs.spring.io/spring-framework/reference/data-access/transaction/event.html](https://docs.spring.io/spring-framework/reference/data-access/transaction/event.html)

> 下一篇：[Feed 流](./15_feed_stream) —— 推模式、拉模式、推拉结合、收件箱游标分页、可靠扇出、在线推送、容量估算
