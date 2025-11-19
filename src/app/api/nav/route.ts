import { NextResponse } from "next/server";

const BASE_CAPITAL = 100_000_000;
const STOCK_ENDPOINT = "https://push2his.eastmoney.com/api/qt/stock/kline/get";
const FUND_ENDPOINT =
  "https://fundmobapi.eastmoney.com/FundMNewApi/FundMNHisNetList";

const STOCK_HEADERS = {
  Referer: "https://quote.eastmoney.com",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
};

const FUND_HEADERS = {
  Referer: "https://fundf10.eastmoney.com",
  "User-Agent":
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  Accept: "application/json, text/plain, */*",
};

type AllocationInput = {
  code: string;
  weight: number;
};

type ParsedSeries = {
  code: string;
  name: string;
  weight: number;
  baseClose: number;
  points: { date: string; close: number }[];
};

function normalizeCode(code: string): string {
  return code?.trim();
}

function buildSecId(code: string): string | null {
  if (!code) return null;
  const firstChar = code[0];
  const marketPrefix = ["5", "6", "9"].includes(firstChar) ? "1" : "0";
  return `${marketPrefix}.${code}`;
}

function isFundCode(code: string): boolean {
  if (!code) return false;
  const upper = code.toUpperCase();
  return (
    upper.endsWith(".OF") ||
    /^0\d{5}$/.test(code) ||
    /^16\d{4}$/.test(code)
  );
}

function parseKlineRows(rows: string[] | undefined): {
  date: string;
  close: number;
}[] {
  if (!rows) return [];
  return rows
    .map((row) => {
      const parts = row.split(",");
      const date = parts[0];
      const close = Number(parts[2]);
      return { date, close };
    })
    .filter((point) => Number.isFinite(point.close))
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
}

async function fetchStockSeries(
  allocation: AllocationInput,
  normalizedWeight: number,
): Promise<ParsedSeries> {
  const code = normalizeCode(allocation.code);
  const secId = buildSecId(code);
  if (!secId) {
    throw new Error(`无法识别代码 ${allocation.code}`);
  }

  const url = new URL(STOCK_ENDPOINT);
  url.searchParams.set("secid", secId);
  url.searchParams.set("klt", "101");
  url.searchParams.set("fqt", "1");
  url.searchParams.set("end", "20500101");
  url.searchParams.set("lmt", "7");
  url.searchParams.set("fields1", "f1,f2,f3,f4,f5,f6");
  url.searchParams.set("fields2", "f51,f52,f53,f54,f55,f56,f57,f58");

  const response = await fetch(url, {
    headers: STOCK_HEADERS,
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`东方财富接口错误：${response.statusText}`);
  }

  const payload = await response.json();
  const data = payload?.data;
  const points = parseKlineRows(data?.klines);

  if (!points.length) {
    throw new Error(`${code} 暂无可用行情`);
  }

  const baseClose = points[0].close;
  if (!baseClose) {
    throw new Error(`${code} 缺少基准价格`);
  }

  return {
    code,
    name: data?.name ?? code,
    weight: normalizedWeight,
    baseClose,
    points,
  };
}

function parseFundRows(datas: any[]): { date: string; close: number }[] {
  if (!Array.isArray(datas)) return [];
  return datas
    .map((item) => ({
      date: item?.FSRQ,
      close: Number(item?.DWJZ ?? item?.NAV ?? item?.JZZZL),
    }))
    .filter((point) => point.date && Number.isFinite(point.close))
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
}

async function fetchFundSeries(
  allocation: AllocationInput,
  normalizedWeight: number,
): Promise<ParsedSeries> {
  const rawCode = normalizeCode(allocation.code);
  const code = rawCode.replace(/\.OF$/i, "");

  const primary = await fetchFundApi(code).catch(() => null);
  const fallback = primary ?? (await fetchFundFromPingzhong(code).catch(() => null));

  if (!fallback) {
    throw new Error(`${rawCode} 暂无可用行情`);
  }

  const { name, points } = fallback;
  if (!points.length) {
    throw new Error(`${rawCode} 暂无可用行情`);
  }

  const baseClose = points[0].close;
  if (!baseClose) {
    throw new Error(`${rawCode} 缺少基准价格`);
  }

  return {
    code: rawCode,
    name: name ?? rawCode,
    weight: normalizedWeight,
    baseClose,
    points,
  };
}

async function fetchFundApi(code: string): Promise<{
  name?: string;
  points: { date: string; close: number }[];
}> {
  const url = new URL(FUND_ENDPOINT);
  url.searchParams.set("FCODE", code);
  url.searchParams.set("pageIndex", "1");
  url.searchParams.set("pageSize", "7");
  url.searchParams.set("clientType", "ios");
  url.searchParams.set("deviceid", "1234567890");
  url.searchParams.set("version", "6.3.8");
  url.searchParams.set("product", "EFund");

  const response = await fetch(url, {
    headers: FUND_HEADERS,
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`基金接口错误：${response.statusText}`);
  }

  const payload = await response.json();
  if (!payload?.Datas?.length) {
    throw new Error("基金接口无数据");
  }

  return {
    name: payload?.Expansion?.SHORTNAME,
    points: parseFundRows(payload.Datas),
  };
}

function extractJsonArray(text: string, key: string): any[] | null {
  const keyIndex = text.indexOf(key);
  if (keyIndex === -1) return null;
  const start = text.indexOf("[", keyIndex);
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (char === "[") depth += 1;
    else if (char === "]") {
      depth -= 1;
      if (depth === 0) {
        const json = text.slice(start, i + 1);
        return JSON.parse(json);
      }
    }
  }
  return null;
}

async function fetchFundFromPingzhong(code: string): Promise<{
  name?: string;
  points: { date: string; close: number }[];
}> {
  const response = await fetch(
    `https://fund.eastmoney.com/pingzhongdata/${code}.js`,
    { cache: "no-store" },
  );

  if (!response.ok) {
    throw new Error("备份接口错误");
  }

  const text = await response.text();
  const nameMatch = text.match(/var\s+fS_name\s*=\s*"([^"]+)"/);
  const trend = extractJsonArray(text, "Data_netWorthTrend");
  if (!trend) {
    throw new Error("备份接口无数据");
  }

  const points = trend
    .map((item: { x?: number; y?: number }) => {
      if (!item || typeof item !== "object" || !item.x) return null;
      const date = new Date(item.x).toISOString().slice(0, 10);
      const close = Number(item?.y);
      if (!Number.isFinite(close)) return null;
      return { date, close };
    })
    .filter((point): point is { date: string; close: number } => Boolean(point));

  const recentPoints = points.slice(-7);

  return {
    name: nameMatch?.[1],
    points: recentPoints,
  };
}

async function fetchSeries(
  allocation: AllocationInput,
  normalizedWeight: number,
): Promise<ParsedSeries> {
  const code = normalizeCode(allocation.code);
  if (isFundCode(code)) {
    try {
      return await fetchFundSeries({ code, weight: allocation.weight }, normalizedWeight);
    } catch (error) {
      // 尝试使用股票接口兜底（部分 0 开头代码也可通过股票接口获取）
      return fetchStockSeries({ code, weight: allocation.weight }, normalizedWeight);
    }
  }
  return fetchStockSeries({ code, weight: allocation.weight }, normalizedWeight);
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const allocations: AllocationInput[] = Array.isArray(body?.allocations)
      ? body.allocations
      : [];

    const sanitized = allocations
      .map((item) => ({
        code: normalizeCode(item.code),
        weight: Number(item.weight),
      }))
      .filter((item) => item.code && Number.isFinite(item.weight) && item.weight > 0);

    if (!sanitized.length) {
      return NextResponse.json(
        { error: "请至少输入一个有效的ETF代码和仓位" },
        { status: 400 },
      );
    }

    const totalWeight = sanitized.reduce((sum, item) => sum + item.weight, 0);
    if (totalWeight <= 0) {
      return NextResponse.json(
        { error: "持仓权重之和必须大于0" },
        { status: 400 },
      );
    }

    const normalized = sanitized.map((item) => ({
      ...item,
      normalizedWeight: item.weight / totalWeight,
    }));

    const series = await Promise.all(
      normalized.map((item) =>
        fetchSeries(item, item.normalizedWeight).catch((error) => ({
          error: error instanceof Error ? error.message : String(error),
          code: item.code,
        })),
      ),
    );

    const failures = series.filter((item) => "error" in item);
    if (failures.length === series.length) {
      return NextResponse.json(
        {
          error: failures.map((f) => `${f.code}: ${f.error}`).join("；"),
        },
        { status: 400 },
      );
    }

    const successfulSeries = series.filter(
      (item): item is ParsedSeries => !("error" in item),
    );

    const allDatesSet = new Set<string>();
    for (const serie of successfulSeries) {
      serie.points.forEach((point) => allDatesSet.add(point.date));
    }

    const allDates = Array.from(allDatesSet).sort(
      (a, b) => new Date(a).getTime() - new Date(b).getTime(),
    );

    if (!allDates.length) {
      return NextResponse.json(
        { error: "未能获取任何有效交易日" },
        { status: 400 },
      );
    }

    const now = new Date();
    const day = now.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = new Date(now);
    monday.setHours(0, 0, 0, 0);
    monday.setDate(now.getDate() + diffToMonday);
    const mondayStr = monday.toISOString().slice(0, 10);
    const todayStr = now.toISOString().slice(0, 10);

    const weekDates = allDates.filter(
      (date) => date >= mondayStr && date <= todayStr,
    );

    const normalizedDay = (() => {
      if (day === 0) return candidateMaxDays(5, weekDates.length);
      if (day === 6) return candidateMaxDays(5, weekDates.length);
      return Math.max(day, 1);
    })();

    function candidateMaxDays(defaultDays: number, available: number): number {
      return available ? Math.min(defaultDays, available) : defaultDays;
    }

    const candidateDates = weekDates.length ? weekDates : allDates;
    const sliceCount = Math.min(normalizedDay, candidateDates.length);
    const targetDates = candidateDates.slice(-sliceCount);

    const filledSeries = successfulSeries.map((serie) => {
      const pointMap = new Map(serie.points.map((point) => [point.date, point.close]));
      let lastClose = serie.points[0]?.close ?? serie.baseClose;
      const filledPoints = targetDates.map((date) => {
        const close = pointMap.get(date);
        if (Number.isFinite(close)) {
          lastClose = Number(close);
        }
        return { date, close: lastClose };
      });
      return { ...serie, points: filledPoints };
    });

    const nav = targetDates.map((date, index) => {
      const weightedReturn = filledSeries.reduce((sum, serie) => {
        const point = serie.points[index];
        if (!point) return sum;
        return sum + serie.weight * (point.close / serie.baseClose);
      }, 0);
      const value = Number((BASE_CAPITAL * weightedReturn).toFixed(2));
      return { date, value };
    });

    return NextResponse.json({
      baseCapital: BASE_CAPITAL,
      nav,
      normalizedWeights: successfulSeries.map((serie) => ({
        code: serie.code,
        name: serie.name,
        weight: Number((serie.weight * 100).toFixed(2)),
      })),
      warnings: failures.map((failure) => `${failure.code}: ${failure.error}`),
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "未知错误，请稍后重试",
      },
      { status: 500 },
    );
  }
}
