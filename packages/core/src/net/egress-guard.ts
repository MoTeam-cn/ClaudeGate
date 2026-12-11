/**
 * 出口守卫：把「出口对不对」从启动时的一次性检查，变成持续状态 + 请求路径上的硬闸。
 *
 * 为什么需要它：代理抖一下、容器重启丢了环境变量、机场节点漂到别的地区 ——
 * 这些都不报错，只是**悄悄变成直连**。等到上游因此封号就晚了。
 * 所以后台定期问一次 Anthropic 的 cdn-cgi/trace，一旦判定 fatal：
 *   - IP_CHECK=block：直接拒绝转发（返回 503），一个字节都不发给上游；
 *   - IP_CHECK=warn ：只记 warn，照常转发。
 *
 * 为什么不去「把号池封了」：出口坏了是这台机器/这条代理的问题，账号本身没毛病。
 * 把账号标成 exhausted 会让它们在面板上看起来像额度耗尽，修好网络后还得手工解封 ——
 * 那是把网络故障写进账号状态。这里改成整池暂停转发，网络一好立刻恢复。
 */
import fs from "node:fs";
import path from "node:path";
import { checkEgress } from "#core/net/ipcheck";
import type { EgressCheck } from "#core/net/ipcheck";
import type { Config, Logger } from "#core/types";
import { L } from "#core/i18n/log";

export interface EgressGuard {
  start(): void;
  stop(): void;
  /** 最近一次结果（没有就是 null） */
  current(): EgressCheck | null;
  /** 立刻重查一次；force 只影响节流（这里不做节流，保留参数给调用方语义） */
  refresh(): Promise<EgressCheck>;
  /** IP_CHECK=block 且最近判定 fatal 时给出原因，否则 null */
  blockedReason(): string | null;
}

let active: EgressGuard | null = null;

/** 请求路径用：拿当前守卫（没有配 IP_CHECK 时就是 null） */
export function activeEgressGuard(): EgressGuard | null {
  return active;
}

/** 请求路径用：被出口闸挡住的原因 */
export function egressBlockedReason(): string | null {
  return active ? active.blockedReason() : null;
}

interface Persisted {
  ip: string | null;
  loc: string | null;
  at: number;
}

export function createEgressGuard(cfg: Config, log: Logger, intervalMs = 5 * 60 * 1000): EgressGuard {
  const file = path.join(cfg.dataDir, "egress.json");
  let last: EgressCheck | null = null;
  let timer: NodeJS.Timeout | null = null;
  let busy: Promise<EgressCheck> | null = null;

  function readLast(): Persisted | null {
    try {
      if (!fs.existsSync(file)) return null;
      const j = JSON.parse(fs.readFileSync(file, "utf8")) as Persisted;
      return typeof j?.ip === "string" ? j : null;
    } catch {
      return null;
    }
  }

  function writeLast(c: EgressCheck): void {
    try {
      const data: Persisted = { ip: c.proxied.ip, loc: c.proxied.loc, at: c.at };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    } catch (e) {
      log.debug?.("出口记录写不进去：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  async function refresh(): Promise<EgressCheck> {
    /* 并发的调用共用同一次探测，别把 trace 打成一串 */
    if (busy) return busy;
    busy = (async () => {
      const prev = readLast();
      const c = await checkEgress(cfg, 8000, prev?.ip ?? null);
      last = c;
      if (c.conclusive && c.proxied.ip) writeLast(c);
      /* 只在「有变化」时说话，别每 5 分钟刷一条一样的 */
      const changed = !prev || prev.ip !== c.proxied.ip || c.verdict === "fatal";
      if (changed) {
        if (c.verdict === "fatal") log.error(L("egress.fatal", { summary: c.summary }));
        else if (c.verdict === "warn") log.warn(L("egress.warn", { summary: c.summary }));
        else log.info(L("egress.ok", { summary: c.summary }));
      } else {
        log.debug?.("出口自检：" + c.summary);
      }
      return c;
    })().finally(() => {
      busy = null;
    });
    return busy;
  }

  const guard: EgressGuard = {
    start(): void {
      if (timer) return;
      timer = setInterval(() => void refresh().catch(() => undefined), intervalMs);
      timer.unref?.();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
    current: () => last,
    refresh,
    blockedReason(): string | null {
      if (cfg.ipCheckMode !== "block") return null;
      if (!last || last.verdict !== "fatal") return null;
      return last.summary;
    }
  };

  active = guard;
  return guard;
}
