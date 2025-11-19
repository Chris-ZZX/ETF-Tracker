"use client";

import { useCallback, useMemo, useState } from "react";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend,
  Filler,
} from "chart.js";
import type { ChartOptions, TooltipItem } from "chart.js";
import { Line } from "react-chartjs-2";

type Allocation = {
  code: string;
  weight: string;
};

type NavPoint = {
  date: string;
  value: number;
};

type ResponsePayload = {
  baseCapital: number;
  nav: NavPoint[];
  normalizedWeights: { code: string; name: string; weight: number }[];
  warnings?: string[];
};

const CODE_HEADER_CANDIDATES = [
  "code",
  "ticker",
  "etf代码",
  "基金代码",
  "证券代码",
  "代码",
];

const WEIGHT_HEADER_CANDIDATES = [
  "weight",
  "权重",
  "配置",
  "建议配置",
  "比例",
  "percent",
  "allocation",
  "target",
];

function detectDelimiter(sampleLine: string): string {
  const delimiters = [",", ";", "\t"];
  let best = ",";
  let bestCount = 0;
  for (const delimiter of delimiters) {
    const count = sampleLine.split(delimiter).length - 1;
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === "\"") {
      if (inQuotes && line[i + 1] === "\"") {
        current += "\"";
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }

  cells.push(current.trim());
  return cells.map((cell) => cell.replace(/^"|"$/g, "").trim());
}

function parseCsvContent(text: string): { headers: string[]; rows: string[][] } | null {
  const normalizedText = stripBom(text);
  const rawLines = normalizedText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (!rawLines.length) {
    return null;
  }

  const delimiter = detectDelimiter(rawLines[0]);
  const parsedLines = rawLines.map((line) => splitCsvLine(line, delimiter));
  const columnCount = Math.max(...parsedLines.map((line) => line.length));
  const normalized = parsedLines.map((line) =>
    line.concat(Array(Math.max(columnCount - line.length, 0)).fill("")),
  );

  if (!normalized.length) {
    return null;
  }

  const headers = normalized[0];
  const rows = normalized.slice(1).filter((row) =>
    row.some((cell) => cell.trim().length > 0),
  );

  return { headers, rows };
}

function findColumnIndex(headers: string[], candidates: string[]): number {
  return headers.findIndex((header) => {
    const normalized = header.trim().toLowerCase();
    return candidates.some((keyword) => normalized.includes(keyword));
  });
}

function looksLikeEtfCode(value: string | undefined): boolean {
  if (!value) return false;
  const cleaned = value.trim();
  return /^\d{6}$/.test(cleaned);
}

function looksLikeWeight(value: string | undefined): boolean {
  const parsed = parseWeight(value ?? "");
  return parsed !== null;
}

function detectColumnByData(
  rows: string[][],
  predicate: (value: string | undefined) => boolean,
): number {
  if (!rows.length) return -1;
  const columnCount = Math.max(...rows.map((row) => row.length));
  let bestScore = 0;
  let bestIndex = -1;

  for (let column = 0; column < columnCount; column += 1) {
    let matches = 0;
    let filled = 0;
    for (const row of rows) {
      const cell = row[column];
      if (cell && cell.trim().length > 0) {
        filled += 1;
        if (predicate(cell)) {
          matches += 1;
        }
      }
    }

    if (filled === 0) continue;
    const score = matches / filled;
    if (score > bestScore && score >= 0.3) {
      bestScore = score;
      bestIndex = column;
    }
  }

  return bestIndex;
}

function parseWeight(value: string): number | null {
  if (!value) return null;
  const cleaned = value.replace(/%/g, "").trim();
  const numeric = Number(cleaned);
  if (!Number.isFinite(numeric)) return null;
  const finalValue = numeric <= 1 ? numeric * 100 : numeric;
  if (finalValue <= 0 || finalValue > 1000) {
    return null;
  }
  return Number(finalValue.toFixed(4));
}

function stripBom(content: string): string {
  if (content.charCodeAt(0) === 0xfeff) {
    return content.slice(1);
  }
  return content;
}

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend,
  Filler,
);

const DEFAULT_ROWS: Allocation[] = [
  { code: "510500", weight: "50" },
  { code: "510300", weight: "50" },
];

export default function HomePage() {
  const [allocations, setAllocations] = useState<Allocation[]>(DEFAULT_ROWS);
  const [navPoints, setNavPoints] = useState<NavPoint[]>([]);
  const [weights, setWeights] = useState<
    ResponsePayload["normalizedWeights"]
  >([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [baseCapital, setBaseCapital] = useState(100_000_000);

  const formatNumber = useCallback(
    (value: number) =>
      new Intl.NumberFormat("zh-CN", {
        style: "currency",
        currency: "CNY",
        notation: "compact",
        maximumFractionDigits: 2,
      }).format(value),
    [],
  );

  const calculateNav = useCallback(
    async (payload: { code: string; weight: number }[]) => {
      if (!payload.length) {
        setError("请至少提供一行有效的 ETF 与权重数据");
        return;
      }

      setIsLoading(true);
      setError(null);
      setWarnings([]);

      try {
        const response = await fetch("/api/nav", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ allocations: payload }),
        });

        const data: ResponsePayload | { error: string } = await response.json();

        if (!response.ok || "error" in data) {
          throw new Error(
            "error" in data ? data.error : "请求失败，请稍后重试",
          );
        }

        setNavPoints(data.nav);
        setWeights(data.normalizedWeights);
        setWarnings(data.warnings?.filter(Boolean) ?? []);
        setBaseCapital(data.baseCapital);
      } catch (err) {
        setNavPoints([]);
        setWeights([]);
        setError(err instanceof Error ? err.message : "未知错误");
        setBaseCapital(100_000_000);
      } finally {
        setIsLoading(false);
      }
    },
    [],
  );

  const handleAllocationChange = (
    index: number,
    field: keyof Allocation,
    value: string,
  ) => {
    setAllocations((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [field]: value } : item)),
    );
  };

  const handleAddRow = () => {
    setAllocations((prev) => [...prev, { code: "", weight: "" }]);
  };

  const handleRemoveRow = (index: number) => {
    if (allocations.length === 1) return;
    setAllocations((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const payload = allocations
      .map((item) => ({ code: item.code.trim(), weight: Number(item.weight) }))
      .filter((item) => item.code && Number.isFinite(item.weight));

    await calculateNav(payload);
  };

  const handleCsvUpload = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = parseCsvContent(text);
      if (!parsed) {
        throw new Error("CSV 内容为空或无法解析");
      }

      const { headers, rows } = parsed;
      let codeIndex = findColumnIndex(headers, CODE_HEADER_CANDIDATES);
      let weightIndex = findColumnIndex(headers, WEIGHT_HEADER_CANDIDATES);

      if (codeIndex === -1) {
        codeIndex = detectColumnByData(rows, looksLikeEtfCode);
      }
      if (weightIndex === -1) {
        weightIndex = detectColumnByData(rows, looksLikeWeight);
      }

      if (codeIndex === -1 || weightIndex === -1) {
        throw new Error("未找到包含 ETF 代码或权重的列，请检查表头");
      }

      const parsedRows = rows
        .map((row) => {
          const code = row[codeIndex]?.trim();
          const weightValue = parseWeight(row[weightIndex]?.trim());
          if (!code || weightValue === null) return null;
          return { code, weight: weightValue };
        })
        .filter((item): item is { code: string; weight: number } => Boolean(item));

      if (!parsedRows.length) {
        throw new Error("CSV 中没有有效的代码与权重数据");
      }

      setAllocations(
        parsedRows.map((row) => ({ code: row.code, weight: String(row.weight) })),
      );

      await calculateNav(parsedRows);
    } catch (err) {
      setError(err instanceof Error ? err.message : "解析 CSV 失败");
    }
  };

  const chartData = useMemo(() => {
    return {
      labels: navPoints.map((point) => point.date),
      datasets: [
        {
          label: "组合净值（元）",
          data: navPoints.map((point) => point.value),
          borderColor: "#2563eb",
          backgroundColor: "rgba(37, 99, 235, 0.2)",
          borderWidth: 2,
          fill: true,
          tension: 0.35,
          pointRadius: 4,
        },
      ],
    };
  }, [navPoints]);

  const chartOptions = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (context: TooltipItem<"line">) =>
              `${context.dataset.label}: ${formatNumber(context.parsed.y ?? 0)}`,
          },
        },
      },
      scales: {
        x: { grid: { display: false } },
        y: {
          ticks: {
            callback: (value: number | string) =>
              typeof value === "number" ? formatNumber(value) : value,
          },
        },
      },
    }),
    [formatNumber],
  );

  return (
    <div className="min-h-screen bg-zinc-50 py-10 text-zinc-900">
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 rounded-2xl bg-white p-8 shadow-lg">
        <header className="flex flex-col gap-2">
          <p className="text-sm font-medium text-blue-600">ETF Portfolio</p>
          <h1 className="text-3xl font-semibold">组合净值跟踪器</h1>
          <p className="text-sm text-zinc-500">
            默认总资金 1 亿元，支持自定义 ETF 代码与权重，自动拉取东方财富
            K 线数据并回算最近一周组合净值。
          </p>
        </header>

        <form className="flex flex-col gap-6" onSubmit={handleSubmit}>
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <span className="text-lg font-semibold">持仓配置</span>
              <button
                type="button"
                onClick={handleAddRow}
                className="rounded-full border border-blue-200 px-3 py-1 text-sm font-medium text-blue-600 transition hover:bg-blue-50"
              >
                + 新增 ETF
              </button>
            </div>

            <div className="flex flex-col gap-3">
              {allocations.map((allocation, index) => (
                <div
                  key={`allocation-${index}`}
                  className="grid gap-3 rounded-xl border border-zinc-100 bg-zinc-50/60 p-4 sm:grid-cols-[1fr_160px_auto]"
                >
                  <label className="flex flex-col text-sm font-medium">
                    ETF 代码
                    <input
                      required
                      value={allocation.code}
                      onChange={(event) =>
                        handleAllocationChange(
                          index,
                          "code",
                          event.target.value,
                        )
                      }
                      placeholder="例如：510500"
                      className="mt-1 rounded-lg border border-zinc-200 px-3 py-2 text-base font-normal focus:border-blue-500 focus:outline-none"
                    />
                  </label>

                  <label className="flex flex-col text-sm font-medium">
                    权重（%）
                    <input
                      required
                      type="number"
                      min="0"
                      step="0.01"
                      value={allocation.weight}
                      onChange={(event) =>
                        handleAllocationChange(
                          index,
                          "weight",
                          event.target.value,
                        )
                      }
                      placeholder="例如：50"
                      className="mt-1 rounded-lg border border-zinc-200 px-3 py-2 text-base font-normal focus:border-blue-500 focus:outline-none"
                    />
                  </label>

                  <button
                    type="button"
                    onClick={() => handleRemoveRow(index)}
                    className="self-end rounded-lg px-3 py-2 text-sm text-zinc-500 hover:bg-zinc-100 disabled:opacity-40"
                    disabled={allocations.length === 1}
                  >
                    删除
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-dashed border-blue-200 bg-blue-50/50 p-6">
            <p className="mb-3 text-sm font-semibold text-blue-700">
              或上传包含“ETF 代码 / 建议配置权重”列的 CSV 表格
            </p>
            <label className="flex flex-col gap-2 text-sm text-blue-900">
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleCsvUpload}
                className="rounded-xl border border-blue-200 bg-white px-4 py-3 text-sm text-zinc-700 file:mr-4 file:cursor-pointer file:rounded-lg file:border-0 file:bg-blue-600 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white hover:border-blue-300"
              />
              <span className="text-xs text-blue-600">
                自动识别表头关键字（如：代码/ETF代码、权重/建议配置）并立即计算。
              </span>
            </label>
          </div>

          <div className="flex flex-col gap-3 rounded-2xl bg-blue-50/70 p-6 text-sm text-blue-900">
            <p>
              ⚠️ 接口使用东方财富公开 K 线数据，若遇到频繁访问限制或数据缺失，可稍后重试或减少
              ETF 数量。
            </p>
            <p>📅 仅计算最近 7 个交易日，结果以交易日收盘价推算。</p>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="flex items-center justify-center rounded-xl bg-blue-600 py-3 text-base font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:bg-blue-300"
          >
            {isLoading ? "计算中..." : "计算最近一周净值"}
          </button>
        </form>

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            {error}
          </div>
        )}

        {!error && navPoints.length > 0 && (
          <section className="flex flex-col gap-6">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-2xl border border-zinc-100 bg-zinc-50/60 p-4">
                <p className="text-sm text-zinc-500">初始资金</p>
                <p className="text-2xl font-semibold text-zinc-900">
                  {formatNumber(baseCapital)}
                </p>
              </div>
              <div className="rounded-2xl border border-zinc-100 bg-zinc-50/60 p-4">
                <p className="text-sm text-zinc-500">最新净值</p>
                <p className="text-2xl font-semibold text-green-600">
                  {formatNumber(navPoints[navPoints.length - 1].value)}
                </p>
              </div>
              <div className="rounded-2xl border border-zinc-100 bg-zinc-50/60 p-4">
                <p className="text-sm text-zinc-500">交易日数量</p>
                <p className="text-2xl font-semibold text-zinc-900">
                  {navPoints.length}
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-zinc-100 bg-white p-4">
              <Line data={chartData} options={chartOptions} />
            </div>

            <div className="rounded-2xl border border-zinc-100 bg-zinc-50/60 p-4">
              <h2 className="mb-4 text-lg font-semibold">归一化权重</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                {weights.map((item) => (
                  <div
                    key={item.code}
                    className="flex items-center justify-between rounded-xl bg-white/80 px-4 py-3 shadow-sm"
                  >
                    <div>
                      <p className="text-sm font-semibold text-zinc-900">
                        {item.name}
                      </p>
                      <p className="text-xs text-zinc-500">{item.code}</p>
                    </div>
                    <p className="text-lg font-semibold text-blue-600">
                      {item.weight}%
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {warnings.length > 0 && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                <p className="font-semibold">部分代码未能成功获取：</p>
                <ul className="list-disc pl-6">
                  {warnings.map((warning, index) => (
                    <li key={`warning-${index}`}>{warning}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
