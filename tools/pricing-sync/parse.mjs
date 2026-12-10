/**
 * 把官方定价页的 HTML 解析成价目表。
 *
 * 纯函数、零依赖、不联网 —— 这样 CI 里能用固定 fixture 做回归，
 * 官方改版式时测试先红，而不是悄悄算出错价。
 *
 * 解析思路：把 HTML 压成「一格一格」的文本序列，再按
 * 「模型名 → 五个价格」的模式往后扫。这比按 DOM 结构抓更抗改版，
 * 因为表格的语义顺序（名字、输入、输出、写5m、写1h、读）是稳定的。
 */

/** HTML → 文本格子数组 */
export function toCells(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, "\u0001")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x27;/g, "'")
    .split("\u0001")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 模型名 → 归一化 id */
export function modelId(label) {
  return String(label)
    .toLowerCase()
    .replace(/^claude\s+/, "claude-")
    .replace(/[\s.]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/-$/, "");
}

/** 从格子里读一个价格（形如 "$4" 或 "$0.10"），跳过分隔符 "/" "MTok" */
function readPrice(cells, i) {
  let j = i;
  while (j < cells.length && (cells[j] === "/" || cells[j] === "MTok")) j++;
  const m = /^\$([0-9]+(?:\.[0-9]+)?)$/.exec(cells[j] ?? "");
  if (!m) return null;
  return { value: Number(m[1]), next: j + 1 };
}

/**
 * 解析主表。返回 { models, warnings }。
 *
 * 「Additional models」小节里的模型没有描述文字，格式略有不同，
 * 但价格序列一样，所以用同一套规则。
 */
export function parsePricing(html) {
  const cells = toCells(html);
  const models = [];
  const warnings = [];
  const seen = new Set();
  /*
   * 观察到的现象：页面里「Claude Xxx」这种字样到处都有 —— 导航栏、产品介绍、
   * 示例文案、脚注。逐个往后扫价格必然读不满五个，于是每个位置都告警，
   * 日志看上去像全线崩了，而真正需要看的只有「最后拿到几个模型」。
   *
   * 所以把「读到价格的模型名」和「纯噪音位置」分开计数：
   * 同一模型名只对第一次失败告警一次，其余静默计数。
   */
  const failedOnce = new Map();
  let skipped = 0;

  for (let i = 0; i < cells.length; i++) {
    const label = cells[i];
    if (!/^Claude [A-Z][A-Za-z]+( \d+(\.\d+)?)?$/.test(label)) continue;
    /* 这几个是产品名，不是模型 —— 「Claude Code」「Claude Console」「Claude Platform」
       都匹配模型名正则，但页面上没有它们的价目表，留着只会让日志多一条假警告 */
    if (label.includes("Code") || label.includes("Platform") || label.includes("Console")) continue;

    /*
     * 先做一次廉价的形态判断：真模型名后面紧跟的就是价格格（"\$15"、"/"、"MTok"）。
     * 产品名（Claude Cowork、Claude Console…）后面跟的是描述文字。
     *
     * 不加这一层的话，页面上每个产品名都会走完整扫描然后失败告警，
     * 而它们根本不是模型 —— 报警等于自欺。
     */
    const nextCell = cells[i + 1] ?? "";
    if (!/^\$[0-9]/.test(nextCell) && nextCell !== "/" && nextCell !== "MTok") continue;

    /* 从名字往后找五个价格：input / output / write5m / write1h / read */
    let j = i + 1;
    const prices = [];
    let guard = 0;
    while (prices.length < 5 && j < cells.length && guard < 40) {
      const p = readPrice(cells, j);
      if (p) {
        prices.push(p.value);
        j = p.next;
      } else {
        /* 遇到下一个模型名就停 —— 说明这一行没有五个价 */
        if (/^Claude [A-Z]/.test(cells[j])) break;
        j++;
      }
      guard++;
    }
    if (prices.length < 5) {
      skipped++;
      if (!failedOnce.has(label)) failedOnce.set(label, prices.length);
      continue;
    }

    const id = modelId(label);
    if (seen.has(id)) continue;
    seen.add(id);

    const [input, output, cacheWrite5m, cacheWrite1h, cacheRead] = prices;
    const entry = { id, label, input, output };
    /* 只写「不符合 0.1x / 1.25x / 2x 关系」的那些，剩下的交给运行时派生 */
    if (Math.abs(cacheRead - input * 0.1) > 1e-9) entry.cacheRead = cacheRead;
    if (Math.abs(cacheWrite5m - input * 1.25) > 1e-9) entry.cacheWrite5m = cacheWrite5m;
    if (Math.abs(cacheWrite1h - input * 2) > 1e-9) entry.cacheWrite1h = cacheWrite1h;
    models.push(entry);
  }

  /*
   * 只有「最终没进表」的模型名才值得告警。
   *
   * 同一个模型在页面上会出现好几次（导航、示例、正文表格），其中一次读满五个价格就算成功；
   * 另外几次必然读不满 —— 那属于页面热闹，不是故障。以前把这些也报出来，
   * 结果 22 条警告里没有一条是真问题，反而把「解析出 21 个模型」这个关键信息淹没了。
   */
  const okLabels = new Set(models.map((m) => m.label));
  for (const [label, n] of failedOnce) {
    if (!okLabels.has(label)) warnings.push(label + " 只读到 " + n + " 个价格");
  }

  return { models, warnings, skipped };
}

/** 校验：任何一条不过就不该写文件 */
export function validate(table, prev) {
  if (!table || !Array.isArray(table.models) || table.models.length === 0) return "没有解析到任何模型";
  for (const m of table.models) {
    if (!m.id) return "模型缺 id";
    if (!(m.input > 0) || m.input > 1000) return m.id + " 的 input 越界：" + m.input;
    if (!(m.output > 0) || m.output > 1000) return m.id + " 的 output 越界：" + m.output;
  }
  if (prev && prev.models && prev.models.length > 0) {
    if (table.models.length < prev.models.length * 0.8) {
      return "模型数从 " + prev.models.length + " 掉到 " + table.models.length;
    }
  }
  return null;
}
