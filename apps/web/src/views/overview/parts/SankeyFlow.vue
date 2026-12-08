<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { EChartsOption } from "echarts";

import EChart from "@/components/EChart.vue";
import type { Trace } from "./trace-model";

/**
 * 请求链路：桑基图。
 *
 * 之前是手写 SVG 的拓扑图 —— 节点卡片、虚线弧、悬停压暗，写了 180 行，
 * 结果又窄又挤：三个账号挤在一列、连线像毛线球。桑基图天生就是表达
 * 「流量从哪来到哪去、各占多少」的，带宽就是请求量，一眼看出谁在扛。
 *
 * 颜色：绿=全部成功，黄=有失败，红=全失败（和号池/日志的状态色一致）。
 */
const props = defineProps<{ traces: Trace[]; upstream?: string }>();
const { t } = useI18n();

/** 「未分配」= 请求在本地就结束了，别让它看起来像一个账号 */
function accountName(raw: string): string {
  return raw === "未分配" || raw === "-" ? t("overview.traceLocalBlock") : raw;
}

const OK = "#4a9d6a";
const WARN = "#d99a1b";
const BAD = "#d9534f";

function shortHost(url?: string): string {
  if (!url) return t("overview.upstream");
  try {
    return new URL(url).host;
  } catch {
    return url.replace(/^https?:\/\//, "");
  }
}

interface Agg {
  count: number;
  errors: number;
  tokens: number;
}

const option = computed<EChartsOption>(() => {
  const up = shortHost(props.upstream);
  const keyAgg = new Map<string, Agg>();
  const acctAgg = new Map<string, Agg>();
  /* 只有真发到上游的请求才算「出口流量」—— 被鉴权/守卫拦下的不进这条边 */
  const acctSent = new Map<string, Agg>();
  const links = new Map<string, Agg>();

  const bump = (m: Map<string, Agg>, k: string, tr: Trace): void => {
    const cur = m.get(k) ?? { count: 0, errors: 0, tokens: 0 };
    cur.count += 1;
    if (tr.status >= 400) cur.errors += 1;
    cur.tokens += tr.tokensIn + tr.tokensOut;
    m.set(k, cur);
  };

  for (const tr of props.traces) {
    bump(keyAgg, tr.key, tr);
    bump(acctAgg, accountName(tr.account), tr);
    bump(links, tr.key + "\u0000" + accountName(tr.account), tr);
    /* 老数据没有 forwarded 字段，按「有账号就算发出去了」兜底 */
    if (tr.forwarded ?? tr.account !== "未分配") bump(acctSent, accountName(tr.account), tr);
  }

  /* 三列：key → 账号 → 上游。标签外摆，否则会压在连线上 */
  const nodes = [
    ...[...keyAgg.keys()].map((n) => ({ name: n, label: { position: "left" as const } })),
    ...[...acctAgg.keys()].map((n) => ({
      name: n,
      label: { position: "right" as const }
    })),
    { name: up, label: { position: "right" as const } }
  ];

  const data = [...links.entries()].map(([k, v]) => {
    const [from, to] = k.split("\u0000");
    return { source: from, target: to, value: v.count, errors: v.errors };
  });
  for (const [a, v] of acctSent) data.push({ source: a, target: up, value: v.count, errors: v.errors });

  return {
    backgroundColor: "transparent",
    tooltip: {
      trigger: "item",
      backgroundColor: "rgba(24,26,30,0.96)",
      borderColor: "rgba(255,255,255,0.12)",
      textStyle: { color: "#e6e6e6", fontSize: 12 },
      formatter: (p: unknown) => {
        const d = p as { dataType?: string; data?: { source?: string; target?: string; value?: number; errors?: number }; name?: string; value?: number };
        if (d.dataType === "edge" && d.data) {
          const err = d.data.errors ?? 0;
          const lines = [d.data.source + " → " + d.data.target, d.data.value + " " + t("overview.traceReqs")];
          if (err > 0) lines.push(t("overview.traceErrors", { n: err }));
          return lines.join("<br/>");
        }
        const agg = keyAgg.get(d.name ?? "") ?? acctAgg.get(d.name ?? "");
        if (!agg) return d.name ?? "";
        return [d.name, agg.count + " " + t("overview.traceReqs"), t("overview.traceTokensK", { n: Math.round(agg.tokens / 1000) })]
          .concat(agg.errors ? [t("overview.traceErrors", { n: agg.errors })] : [])
          .join("<br/>");
      }
    },
    series: [
      {
        type: "sankey",
        left: 96,
        right: 128,
        top: 16,
        bottom: 16,
        nodeWidth: 10,
        nodeGap: 22,
        draggable: false,
        emphasis: { focus: "adjacency" },
        data: nodes,
        links: data,
        label: {
          color: "#cfd3d8",
          fontSize: 12,
          formatter: (p: { name?: string }) => p.name ?? ""
        },
        lineStyle: { color: "source", opacity: 0.26, curveness: 0.5 },
        itemStyle: { borderWidth: 0, color: "#5b6b7f" }
      }
    ],
    /* 桑基边按成功率上色 */
    visualMap: undefined
  } as EChartsOption;
});

/* 边色：成功率决定，直接改 series.links 的 lineStyle */
const colored = computed<EChartsOption>(() => {
  const base = option.value as {
    series: Array<{ links: Array<{ errors?: number; value: number; lineStyle?: unknown }> }>;
  };
  const o = JSON.parse(JSON.stringify(option.value)) as typeof base & Record<string, unknown>;
  for (const l of o.series[0]!.links) {
    const err = l.errors ?? 0;
    const color = err === 0 ? OK : err < l.value ? WARN : BAD;
    l.lineStyle = { color, opacity: 0.3, curveness: 0.5 };
    delete l.errors;
  }
  return o as EChartsOption;
});
</script>

<template>
  <div>
    <e-chart :option="colored" :height="Math.max(180, Math.min(360, 120 + new Set(traces.map((x) => x.account)).size * 46))" />
    <div class="trace-legend">
      <span><i class="tl-ok" />{{ t("overview.traceAllOk") }}</span>
      <span><i class="tl-warn" />{{ t("overview.traceSomeFail") }}</span>
      <span><i class="tl-bad" />{{ t("overview.traceAllFail") }}</span>
      <span class="dim">{{ t("overview.traceWidth") }}</span>
    </div>
  </div>
</template>
