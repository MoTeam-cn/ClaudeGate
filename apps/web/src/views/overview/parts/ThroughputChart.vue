<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { EChartsOption } from "echarts";

import EChart from "@/components/EChart.vue";
import { fmtTime } from "@/utils/format";

/**
 * RPM / TPM 一分钟桶走势。
 *
 * 原来是两个自绘 SVG + 手写十字准星：横竖两条虚线、一个圆点、一个读数框，
 * 又大又笨，还占了两块 96px 的高度。换成一张双线图：一条时间轴、一个
 * 跟随鼠标的 tooltip，读数反而更全（同一时刻两条线的值一起给）。
 */
const props = defineProps<{ minute: Array<{ at: number; requests: number; tokensIn: number; tokensOut: number }> }>();
const { t } = useI18n();

const option = computed<EChartsOption>(() => {
  const rows = props.minute;
  return {
    backgroundColor: "transparent",
    grid: { left: 46, right: 52, top: 30, bottom: 26 },
    tooltip: {
      trigger: "axis",
      backgroundColor: "rgba(24,26,30,0.96)",
      borderColor: "rgba(255,255,255,0.12)",
      textStyle: { color: "#e6e6e6", fontSize: 12 },
      axisPointer: {
        type: "line",
        lineStyle: { color: "rgba(255,255,255,0.22)", width: 1, type: "dashed" }
      },
      formatter: (params: unknown) => {
        const arr = params as Array<{ axisValue: number | string; seriesName: string; value: number; color: string }>;
        if (!arr.length) return "";
        const head = fmtTime(Number(arr[0]!.axisValue), false);
        const lines = arr.map(
          (p) =>
            '<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:' +
            p.color +
            ';margin-right:6px"></span>' +
            p.seriesName +
            "：<b>" +
            Math.round(p.value).toLocaleString() +
            "</b>"
        );
        return head + "<br/>" + lines.join("<br/>");
      }
    },
    legend: {
      top: 0,
      right: 0,
      itemWidth: 10,
      itemHeight: 8,
      textStyle: { color: "#9aa0a8", fontSize: 11 },
      data: ["RPM", "TPM"]
    },
    xAxis: {
      type: "category",
      data: rows.map((r) => String(r.at)),
      boundaryGap: false,
      axisLine: { lineStyle: { color: "rgba(255,255,255,0.12)" } },
      axisTick: { show: false },
      axisLabel: {
        color: "#7c838c",
        fontSize: 10,
        /* 只留「时:分」：带日期会把刻度挤成一团 */
        formatter: (v: string) => fmtTime(Number(v), false).slice(11)
      }
    },
    yAxis: [
      {
        type: "value",
        name: "RPM",
        nameGap: 10,
        nameTextStyle: { color: "#7c838c", fontSize: 10, align: "left" },
        splitLine: { lineStyle: { color: "rgba(255,255,255,0.05)" } },
        axisLabel: { color: "#7c838c", fontSize: 10 }
      },
      {
        type: "value",
        name: "TPM",
        nameGap: 10,
        nameTextStyle: { color: "#7c838c", fontSize: 10, align: "right" },
        splitLine: { show: false },
        axisLabel: {
          color: "#7c838c",
          fontSize: 10,
          formatter: (v: number) => (v >= 1000 ? Math.round(v / 1000) + "k" : String(v))
        }
      }
    ],
    series: [
      {
        name: "RPM",
        type: "line",
        smooth: 0.25,
        symbol: "none",
        data: rows.map((r) => r.requests),
        lineStyle: { width: 1.6, color: "#4c8dff" },
        areaStyle: { color: "rgba(76,141,255,0.12)" }
      },
      {
        name: "TPM",
        type: "line",
        yAxisIndex: 1,
        smooth: 0.25,
        symbol: "none",
        data: rows.map((r) => r.tokensIn + r.tokensOut),
        lineStyle: { width: 1.6, color: "#18a058" },
        areaStyle: { color: "rgba(24,160,88,0.10)" }
      }
    ]
  } as EChartsOption;
});
</script>

<template>
  <e-chart :option="option" :height="190" />
</template>
