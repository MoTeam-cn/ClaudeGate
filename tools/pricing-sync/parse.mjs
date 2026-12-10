/**
 * 把官方定价页的 HTML 解析成价目表。
 *
 * 纯函数、零依赖、不联网 —— 这样 CI 里能用固定 fixture 做回归，
 * 官方改版式时测试先红，而不是悄悄算出错价。
 *
 * 解析分两层：
 *
 * 1. **按表行**（`<tr>`）解析 —— 主流路径。一行里有模型名和五个价格，
 *    天然不会把「导航栏里的模型名」和「隔壁行的价格」拼到一起。
 * 2. **全文兜底** —— 万一版式不再用表格，退回「压平文本、按模型名往后扫」。
 *    这条路径以前是唯一路径，也是噪音的来源：页面上每个「Claude Xxx」字样
 *    都会触发一次扫描，读不满五个价格就告警，日志看着像全线崩了。
 */

const CELL = "\u0001";
/** 行分隔符：</tr> 被替换成它，这样按行解析时不会跨行拼价格 */
const ROW_SEP = "\u0002";

/** HTML → 文本格子数组（扁平，保留给需要整页顺序的场景） */
export function toCells(html) {
  return flatten(html)
    .split(new RegExp("[" + CELL + ROW_SEP + "]"))
    .map((s) => s.trim())
    .filter(Boolean);
}

/** HTML → 二维数组，一行一组格子 */
export function toRows(html) {
  return flatten(html)
    .split(ROW_SEP)
    .map((row) =>
      row
        .split(CELL)
        .map((s) => s.trim())
        .filter(Boolean)
    )
    .filter((row) => row.length > 0);
}

function flatten(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<\/tr>/gi, ROW_SEP)
    .replace(/<[^>]+>/g, CELL)
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x27;/g, "'");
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

const MODEL_RE = /^Claude [A-Z][A-Za-z]+( \d+(\.\d+)?)?$/;

/**
 * 产品名不是模型。
 *
 * 「Claude Code」「Claude Console」「Claude Cowork」这些都匹配模型名正则，
 * 但页面上根本没有它们的价目表 —— 不排掉的话每轮同步都白报几条警告。
 */
const PRODUCT_WORDS = ["Code", "Platform", "Console", "Cowork", "Duet", "Tag", "Security", "Science", "Ship", "Academy"];
function isProductName(label) {
  return PRODUCT_WORDS.some((w) => label.includes(w));
}

/** 从格子里读一个价格（形如 "$4" 或 "$0.10"），跳过分隔符 "/" "MTok" */
function readPrice(cells, i) {
  let j = i;
  while (j < cells.length && (cells[j] === "/" || cells[j] === "MTok")) j++;
  const m = /^\$([0-9]+(?:\.[0-9]+)?)$/.exec(cells[j] ?? "");
  if (!m) return null;
  return { value: Number(m[1]), next: j + 1 };
}

/** 从 from 开始连读五个价格：input / output / write5m / write1h / read */
function readFive(cells, from) {
  const prices = [];
  let j = from;
  let guard = 0;
  while (prices.length < 5 && j < cells.length && guard < 60) {
    const p = readPrice(cells, j);
    if (p) {
      prices.push(p.value);
      j = p.next;
    } else {
      j++;
    }
    guard++;
  }
  return prices;
}

function toEntry(label, prices) {
  const id = modelId(label);
  const [input, output, cacheWrite5m, cacheWrite1h, cacheRead] = prices;
  const entry = { id, label, input, output };
  /* 只写「不符合 0.1x / 1.25x / 2x 关系」的那些，剩下的交给运行时派生 */
  if (Math.abs(cacheRead - input * 0.1) > 1e-9) entry.cacheRead = cacheRead;
  if (Math.abs(cacheWrite5m - input * 1.25) > 1e-9) entry.cacheWrite5m = cacheWrite5m;
  if (Math.abs(cacheWrite1h - input * 2) > 1e-9) entry.cacheWrite1h = cacheWrite1h;
  return entry;
}

/**
 * 解析主表。返回 { models, warnings, skipped }。
 *
 * skipped 是「看着像模型名、但这一行没有完整价格」的位置数 —— 导航栏、
 * 产品介绍、示例文案都会落进这里，属于正常现象，不该报警。
 */
export function parsePricing(html) {
  const models = [];
  const seen = new Set();
  const skippedLabels = new Map();

  const take = (label, prices) => {
    if (prices.length < 5) {
      if (!skippedLabels.has(label)) skippedLabels.set(label, prices.length);
      return false;
    }
    const id = modelId(label);
    if (seen.has(id)) return true;
    seen.add(id);
    models.push(toEntry(label, prices));
    return true;
  };

  /* 主路径：逐行解析 */
  for (const row of toRows(html)) {
    for (let i = 0; i < row.length; i++) {
      const label = row[i];
      if (!MODEL_RE.test(label) || isProductName(label)) continue;
      take(label, readFive(row, i + 1));
      break;
    }
  }

  /* 兜底：版式不再用表格时，退回整页顺序扫描 */
  if (models.length === 0) {
    const cells = toCells(html);
    for (let i = 0; i < cells.length; i++) {
      const label = cells[i];
      if (!MODEL_RE.test(label) || isProductName(label)) continue;
      /* 遇到下一个模型名就读不满，readFive 自己会停 */
      take(label, readFive(cells, i + 1));
    }
  }

  /*
   * 只有「最终没进表」的模型名才值得告警。
   *
   * 同一个模型在页面上会出现好几次（导航、示例、正文表格），其中一次读满五个价格
   * 就算成功；其余位置读不满属于页面热闹，不是故障。之前把这些也报出来，
   * 22 条警告里没有一条是真问题，反而把「解析出 21 个模型」这个关键信息淹没了。
   */
  const warnings = [];
  for (const [label, n] of skippedLabels) {
    if (!models.some((m) => m.label === label)) warnings.push(label + " 只读到 " + n + " 个价格");
  }
  let skipped = 0;
  for (const n of skippedLabels.values()) skipped++;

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
