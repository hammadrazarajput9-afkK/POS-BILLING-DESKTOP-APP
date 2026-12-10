import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BRAND_PREFIXES = [
  'TECNO',
  'VIVO',
  'OPPO',
  'INFINIX',
  'REDMI',
  'XIAOMI',
  'REALME',
  'SAMSUNG',
  'ITEL',
  'HONOR',
  'HUAWEI',
  'NOKIA',
  'MOTOROLA',
  'MOTO',
  'ONEPLUS',
  'ONE PLUS',
  'POCO',
  'NOTHING',
  'ZTE',
  'APPLE',
  'GOOGLE',
  'LENOVO',
  'QMOBILE',
  'Q MOBILE',
  'SPARX',
  'VGOTEL',
  'SEGO',
  'DANY',
  'CALME',
  'GFIVE',
  "G'FIVE",
];

function stripCompanyBrandAndUpper(rawModel: string, brandHint?: string): string {
  let clean = (rawModel || '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!clean) return '';

  const hintUpper = (brandHint || '').replace(/\s+/g, ' ').trim().toUpperCase();
  const candidates = Array.from(
    new Set([hintUpper, ...BRAND_PREFIXES].filter(Boolean))
  ).sort((a, b) => b.length - a.length);

  for (let pass = 0; pass < 2; pass++) {
    let stripped = false;
    for (const brand of candidates) {
      if (clean === brand) continue;
      if (clean.startsWith(`${brand} `)) {
        const rest = clean.slice(brand.length).trim();
        if (rest) {
          clean = rest;
          stripped = true;
          break;
        }
      }
      if (clean.startsWith(`${brand}-`)) {
        const rest = clean.slice(brand.length + 1).trim();
        if (rest) {
          clean = rest;
          stripped = true;
          break;
        }
      }
    }
    if (!stripped) break;
  }

  return clean.replace(/\s+/g, ' ').trim();
}

function normalizeUpperColor(rawColor?: string): string {
  return (rawColor || '')
    .replace(/^(color|colour)\s*[:\-]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function normalizeCapacity(rawVal?: string, kind?: 'ram' | 'storage'): string {
  const clean = (rawVal || '').toString().trim().toUpperCase();
  if (!clean) return '';

  const tbMatch = clean.match(/(\d+(?:\.\d+)?)\s*TB/);
  if (tbMatch) return `${tbMatch[1]}TB`;

  const gbMatch = clean.match(/(\d+)\s*(?:GB)?/);
  if (!gbMatch) return clean;
  const num = Number(gbMatch[1]);
  if (!Number.isFinite(num) || num <= 0) return clean;

  if (kind === 'ram' && num > 32 && num >= 64) {
    return `${num}GB`;
  }
  return `${num}GB`;
}

function parseRamStoragePair(ramRaw?: string, storageRaw?: string): { ram: string; storage: string } {
  const combined = `${ramRaw || ''} ${storageRaw || ''}`.trim();
  const plusMatch = combined.match(/(\d+)\s*\+\s*(\d+)\s*(?:GB)?/i);
  if (plusMatch && (!ramRaw || !storageRaw || ramRaw.includes('+') || storageRaw.includes('+'))) {
    const a = Number(plusMatch[1]);
    const b = Number(plusMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) {
      const storageNum = Math.max(a, b);
      const ramNum = Math.min(a, b);
      return {
        ram: `${ramNum}GB`,
        storage: `${storageNum}GB`,
      };
    }
  }

  let ram = normalizeCapacity(ramRaw, 'ram');
  let storage = normalizeCapacity(storageRaw, 'storage');

  const rNum = parseInt(ram, 10);
  const sNum = parseInt(storage, 10);
  if (
    Number.isFinite(rNum) &&
    Number.isFinite(sNum) &&
    rNum >= 32 &&
    sNum <= 24 &&
    !storage.includes('TB')
  ) {
    ram = `${sNum}GB`;
    storage = `${rNum}GB`;
  }

  return { ram, storage };
}

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function extractJsonFromText(text: string): any {
  const trimmed = (text || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch) {
      try {
        return JSON.parse(fenceMatch[1].trim());
      } catch {
        // continue to bracket scan
      }
    }
    const arrStart = trimmed.indexOf('[');
    const arrEnd = trimmed.lastIndexOf(']');
    if (arrStart !== -1 && arrEnd > arrStart) {
      try {
        return JSON.parse(trimmed.slice(arrStart, arrEnd + 1));
      } catch {
        // ignore
      }
    }
    const objStart = trimmed.indexOf('{');
    const objEnd = trimmed.lastIndexOf('}');
    if (objStart !== -1 && objEnd > objStart) {
      try {
        return JSON.parse(trimmed.slice(objStart, objEnd + 1));
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function normalizeMatchTokens(s: string): string[] {
  return (s || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

interface ExtractedSticker {
  imageIndex: number;
  brand: string;
  modelCode: string;
  rawModelText: string;
  ram: string;
  storage: string;
  color: string;
  imei1: string;
  isReadable: boolean;
  confidence: 'high' | 'medium' | 'low';
  unclearFields: string[];
  unclearReason: string;
}

interface ExtractedBillItem {
  billImageIndex: number;
  rawName: string;
  brandHint: string;
  modelHint: string;
  ramHint: string;
  storageHint: string;
  qty: number;
  costPrice: number | null;
  unclearCost: boolean;
  rawLine: string;
  unclearReason: string;
}

interface ModelResolution {
  queryKey: string;
  officialFullName: string;
  formattedModelName: string;
  uncertain: boolean;
  candidates: string[];
  reason: string;
  sources: Array<{ title: string; uri: string }>;
}

let googleSearchCooldownUntil = 0;

async function sleepMs(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isQuotaError(err: any): boolean {
  const msg = String(err?.message || err || '').toLowerCase();
  const status = Number(err?.status || err?.code || 0);
  return (
    status === 429 ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit')
  );
}

function isTransientOverloadError(err: any): boolean {
  const msg = String(err?.message || err || '').toLowerCase();
  const status = Number(err?.status || err?.code || 0);
  return (
    status === 503 ||
    status === 502 ||
    status === 504 ||
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded')
  );
}

function formatReadableGeminiError(err: any): { status: number; message: string } {
  const raw = String(err?.message || err || '').trim();
  if (isQuotaError(err)) {
    return {
      status: 429,
      message:
        'Gemini API quota limit poori ho gayi hai. Thori dair baad dobara try karein ya Settings > Secrets mein billing-enabled API key select karein.',
    };
  }
  try {
    const parsed = JSON.parse(raw);
    const innerMsg = parsed?.error?.message || parsed?.message;
    const innerCode = Number(parsed?.error?.code || parsed?.code || 0);
    if (innerCode === 503 || String(innerMsg).toLowerCase().includes('high demand')) {
      return {
        status: 503,
        message: 'AI server par abhi load zyada hai. 5–10 second baad dobara Scan karein.',
      };
    }
    if (innerMsg) {
      return {
        status: innerCode >= 400 && innerCode < 600 ? innerCode : 500,
        message: String(innerMsg),
      };
    }
  } catch {
    // not JSON string
  }
  if (raw.toLowerCase().includes('high demand') || raw.includes('503')) {
    return {
      status: 503,
      message: 'AI server par abhi load zyada hai. 5–10 second baad dobara Scan karein.',
    };
  }
  return {
    status: 500,
    message: raw || 'Failed to analyze box sticker and bill photos.',
  };
}

async function generateContentWithRetry(
  ai: GoogleGenAI,
  params: {
    contents: any;
    config?: any;
  }
) {
  try {
    return await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: params.contents,
      config: params.config,
    });
  } catch (err: any) {
    if (!isQuotaError(err) && !isTransientOverloadError(err)) {
      throw err;
    }
    if (isTransientOverloadError(err)) {
      await sleepMs(1000);
    }
    return await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: params.contents,
      config: params.config,
    });
  }
}

async function extractStickersBatch(
  ai: GoogleGenAI,
  batch: Array<{ imageIndex: number; mimeType: string; data: string }>
): Promise<ExtractedSticker[]> {
  const parts: any[] = [
    {
      text:
        'You are reading smartphone box bottom specification/IMEI stickers. ' +
        'For EACH labeled sticker image below (one output object per STICKER_IMAGE_INDEX), extract accurately:\n' +
        '1. brand: Manufacturer/company name visible on the box or label (e.g., TECNO, VIVO, OPPO, INFINIX, REDMI, XIAOMI, REALME, SAMSUNG, ITEL, HONOR).\n' +
        '2. modelCode: Exact technical model code OR model name printed on the label (e.g., "KO3", "V2422", "X6531", "CPH2669", "SM-A155F", or marketing name if printed).\n' +
        '3. rawModelText: Any full model text visible on the sticker.\n' +
        '4. ram and storage: Notice Pakistani/Asian phone box notation like "128+4 GB" means storage="128GB" and ram="4GB". "256+8" means storage="256GB", ram="8GB". For extended RAM like "128+(4+4)", use physical base RAM "4GB" and storage "128GB".\n' +
        '5. color: Exact color printed on the sticker (e.g. "FORGE ORANGE", "MIDNIGHT BLACK").\n' +
        '6. imei1: Extract ONLY the FIRST 15-digit IMEI ("IMEI" or "IMEI 1" / "IMEI1"). Ignore IMEI 2! Clean spaces/dashes so it is digits only. If any digit is blurry, cut off, or not 15 digits, set unclearFields to include "imei1" and explain in unclearReason.\n' +
        '7. Never guess unreadable numbers or model codes. If anything is blurry/glare/cropped, set confidence="medium" or "low", list unclearFields, and state unclearReason.',
    },
  ];

  for (const item of batch) {
    parts.push({ text: `STICKER_IMAGE_INDEX: ${item.imageIndex}` });
    parts.push({
      inlineData: {
        mimeType: item.mimeType,
        data: item.data,
      },
    });
  }

  const response = await generateContentWithRetry(ai, {
    contents: parts,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          stickers: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                imageIndex: { type: Type.INTEGER },
                brand: { type: Type.STRING },
                modelCode: { type: Type.STRING },
                rawModelText: { type: Type.STRING },
                ram: { type: Type.STRING },
                storage: { type: Type.STRING },
                color: { type: Type.STRING },
                imei1: { type: Type.STRING },
                isReadable: { type: Type.BOOLEAN },
                confidence: { type: Type.STRING },
                unclearFields: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                unclearReason: { type: Type.STRING },
              },
              required: [
                'imageIndex',
                'brand',
                'modelCode',
                'rawModelText',
                'ram',
                'storage',
                'color',
                'imei1',
                'isReadable',
                'confidence',
                'unclearFields',
                'unclearReason',
              ],
            },
          },
        },
        required: ['stickers'],
      },
    },
  });

  const parsed = extractJsonFromText(response.text || '');
  const list = Array.isArray(parsed?.stickers) ? parsed.stickers : [];

  return list.map((s: any) => {
    const cleanImei = String(s.imei1 || '').replace(/\D/g, '');
    const { ram, storage } = parseRamStoragePair(s.ram, s.storage);
    const unclearFields: string[] = Array.isArray(s.unclearFields)
      ? s.unclearFields.map((f: any) => String(f))
      : [];
    let unclearReason = String(s.unclearReason || '').trim();

    if (!/^\d{15}$/.test(cleanImei)) {
      if (!unclearFields.includes('imei1')) unclearFields.push('imei1');
      if (!unclearReason) {
        unclearReason = cleanImei
          ? `IMEI 1 has ${cleanImei.length} digits instead of 15.`
          : 'IMEI 1 could not be read clearly from sticker.';
      }
    }

    const confRaw = String(s.confidence || 'medium').toLowerCase();
    const confidence: 'high' | 'medium' | 'low' =
      confRaw === 'high' ? 'high' : confRaw === 'low' ? 'low' : 'medium';

    return {
      imageIndex: Number(s.imageIndex) || 0,
      brand: String(s.brand || '').trim().toUpperCase(),
      modelCode: String(s.modelCode || '').trim().toUpperCase(),
      rawModelText: String(s.rawModelText || '').trim(),
      ram,
      storage,
      color: normalizeUpperColor(s.color),
      imei1: cleanImei,
      isReadable: Boolean(s.isReadable),
      confidence,
      unclearFields,
      unclearReason,
    };
  });
}

async function extractBillBatch(
  ai: GoogleGenAI,
  bills: Array<{ billImageIndex: number; mimeType: string; data: string }>
): Promise<ExtractedBillItem[]> {
  if (bills.length === 0) return [];

  const parts: any[] = [
    {
      text:
        'You are reading a wholesale mobile supplier purchase bill/invoice photo. ' +
        'Extract EVERY product line item from the bill image(s) with ONLY the unit Cost Price (purchase rate per mobile). ' +
        'IMPORTANT:\n' +
        '- Extract costPrice as the per-unit purchase cost (if the bill shows Qty and Line Total without explicit Unit Rate, divide total by Qty only if clearly unambiguous; otherwise mark unclearCost=true).\n' +
        '- Do NOT invent prices, wholesale prices, or retail sale prices.\n' +
        '- Extract ramHint and storageHint if shown on the bill line (e.g. "4/128", "8+256").\n' +
        '- If handwriting or print for a price is blurry or cut off, set costPrice=null, unclearCost=true, and explain in unclearReason.',
    },
  ];

  for (const b of bills) {
    parts.push({ text: `BILL_IMAGE_INDEX: ${b.billImageIndex}` });
    parts.push({
      inlineData: {
        mimeType: b.mimeType,
        data: b.data,
      },
    });
  }

  const response = await generateContentWithRetry(ai, {
    contents: parts,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          billItems: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                billImageIndex: { type: Type.INTEGER },
                rawName: { type: Type.STRING },
                brandHint: { type: Type.STRING },
                modelHint: { type: Type.STRING },
                ramHint: { type: Type.STRING },
                storageHint: { type: Type.STRING },
                qty: { type: Type.INTEGER },
                costPrice: { type: Type.NUMBER, nullable: true },
                unclearCost: { type: Type.BOOLEAN },
                rawLine: { type: Type.STRING },
                unclearReason: { type: Type.STRING },
              },
              required: [
                'billImageIndex',
                'rawName',
                'brandHint',
                'modelHint',
                'ramHint',
                'storageHint',
                'qty',
                'unclearCost',
                'rawLine',
                'unclearReason',
              ],
            },
          },
        },
        required: ['billItems'],
      },
    },
  });

  const parsed = extractJsonFromText(response.text || '');
  const list = Array.isArray(parsed?.billItems) ? parsed.billItems : [];

  return list.map((b: any) => {
    const { ram, storage } = parseRamStoragePair(b.ramHint, b.storageHint);
    const numCost =
      b.costPrice !== null && b.costPrice !== undefined && Number.isFinite(Number(b.costPrice)) && Number(b.costPrice) > 0
        ? Number(b.costPrice)
        : null;
    return {
      billImageIndex: Number(b.billImageIndex) || 0,
      rawName: String(b.rawName || '').trim(),
      brandHint: String(b.brandHint || '').trim().toUpperCase(),
      modelHint: String(b.modelHint || '').trim().toUpperCase(),
      ramHint: ram,
      storageHint: storage,
      qty: Math.max(1, Number(b.qty) || 1),
      costPrice: numCost,
      unclearCost: Boolean(b.unclearCost) || numCost === null,
      rawLine: String(b.rawLine || '').trim(),
      unclearReason: String(b.unclearReason || '').trim(),
    };
  });
}

async function resolveModelCodesWithSearch(
  ai: GoogleGenAI,
  queries: Array<{ queryKey: string; brand: string; modelCode: string; rawModelText: string }>
): Promise<Map<string, ModelResolution>> {
  const resultMap = new Map<string, ModelResolution>();
  if (queries.length === 0) return resultMap;

  const queryLines = queries
    .map(
      (q, i) =>
        `${i + 1}. queryKey="${q.queryKey}" | brand="${q.brand}" | modelCode="${q.modelCode}" | rawText="${q.rawModelText}"`
    )
    .join('\n');

  const prompt =
    'Use Google Search to find the official smartphone marketing model name for each smartphone technical model code below ' +
    '(especially Pakistani/global models such as TECNO, VIVO, OPPO, INFINIX, REDMI, XIAOMI, REALME, SAMSUNG, ITEL, HONOR).\n' +
    'Examples:\n' +
    '- TECNO KO3 -> "Tecno Spark Go 1" or "Tecno Spark 50C" (verify exact official model from current search results!)\n' +
    '- VIVO V2422 -> verify exact official Vivo marketing name\n' +
    '- OPPO CPH2669 -> verify exact official Oppo marketing name\n\n' +
    'Queries:\n' +
    queryLines +
    '\n\nReturn ONLY a raw JSON array (no markdown prose outside the JSON) matching each queryKey with this structure:\n' +
    '[{"queryKey":"...","officialFullName":"e.g. Tecno Spark 50C","uncertain":false,"candidates":["Alt Model 1","Alt Model 2"],"reason":""}]\n' +
    'Rules:\n' +
    '- If search results clearly confirm one official marketing name, set uncertain=false and put alternate names if any in candidates[].\n' +
    '- If multiple distinct models share that code or the code is missing/ambiguous, set uncertain=true, list the possible marketing names in candidates[], and explain briefly in reason.';

  try {
    if (Date.now() < googleSearchCooldownUntil) {
      throw new Error('SEARCH_COOLDOWN');
    }

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const sources: Array<{ title: string; uri: string }> = chunks
      .map((c: any) => ({
        title: String(c?.web?.title || '').trim(),
        uri: String(c?.web?.uri || '').trim(),
      }))
      .filter((s: { title: string; uri: string }) => Boolean(s.uri))
      .slice(0, 6);

    const parsed = extractJsonFromText(response.text || '');
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.results)
      ? parsed.results
      : [];

    for (const q of queries) {
      const match = arr.find((r: any) => String(r?.queryKey || '') === q.queryKey);
      const rawOfficial = String(match?.officialFullName || q.rawModelText || q.modelCode || '').trim();
      const formatted = stripCompanyBrandAndUpper(rawOfficial, q.brand) || stripCompanyBrandAndUpper(q.modelCode, q.brand);
      const rawCandidates: string[] = Array.isArray(match?.candidates)
        ? match.candidates.map((c: any) => stripCompanyBrandAndUpper(String(c || ''), q.brand)).filter(Boolean)
        : [];
      const uniqueCandidates = Array.from(new Set([formatted, ...rawCandidates].filter(Boolean)));

      resultMap.set(q.queryKey, {
        queryKey: q.queryKey,
        officialFullName: rawOfficial,
        formattedModelName: formatted,
        uncertain: Boolean(match?.uncertain) || !formatted,
        candidates: uniqueCandidates,
        reason: String(match?.reason || '').trim(),
        sources,
      });
    }
  } catch (err: any) {
    if (isQuotaError(err)) {
      googleSearchCooldownUntil = Date.now() + 5 * 60_000;
    }
    try {
      const fallbackResp = await generateContentWithRetry(ai, {
        contents:
          'Identify the official smartphone marketing model names for these technical model codes if known with high confidence; otherwise keep modelCode and set uncertain=true:\n' +
          queryLines,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                queryKey: { type: Type.STRING },
                officialFullName: { type: Type.STRING },
                uncertain: { type: Type.BOOLEAN },
                candidates: { type: Type.ARRAY, items: { type: Type.STRING } },
                reason: { type: Type.STRING },
              },
              required: ['queryKey', 'officialFullName', 'uncertain', 'candidates', 'reason'],
            },
          },
        },
      });
      const arr = extractJsonFromText(fallbackResp.text || '');
      const list = Array.isArray(arr) ? arr : [];
      for (const q of queries) {
        const match = list.find((r: any) => String(r?.queryKey || '') === q.queryKey);
        const rawOfficial = String(match?.officialFullName || q.rawModelText || q.modelCode || '').trim();
        const formatted =
          stripCompanyBrandAndUpper(rawOfficial, q.brand) ||
          stripCompanyBrandAndUpper(q.modelCode, q.brand);
        const rawCandidates: string[] = Array.isArray(match?.candidates)
          ? match.candidates.map((c: any) => stripCompanyBrandAndUpper(String(c || ''), q.brand)).filter(Boolean)
          : [];
        const fallbackCode = stripCompanyBrandAndUpper(q.modelCode, q.brand);
        const uniqueCandidates = Array.from(
          new Set([formatted, ...rawCandidates, fallbackCode].filter(Boolean))
        );
        resultMap.set(q.queryKey, {
          queryKey: q.queryKey,
          officialFullName: rawOfficial,
          formattedModelName: formatted,
          uncertain: true,
          candidates: uniqueCandidates,
          reason:
            String(match?.reason || '').trim() ||
            'Live web search quota unavailable — please verify suggested model name.',
          sources: [],
        });
      }
      return resultMap;
    } catch {
      for (const q of queries) {
        const formatted = stripCompanyBrandAndUpper(q.rawModelText || q.modelCode, q.brand);
        resultMap.set(q.queryKey, {
          queryKey: q.queryKey,
          officialFullName: q.rawModelText || q.modelCode,
          formattedModelName: formatted,
          uncertain: true,
          candidates: formatted ? [formatted] : [],
          reason: 'Web search could not confirm this model code automatically — please verify model name.',
          sources: [],
        });
      }
    }
  }

  return resultMap;
}

function matchBillItemForGroup(
  group: {
    formattedModelName: string;
    officialFullName: string;
    modelCode: string;
    brand: string;
    ram: string;
    storage: string;
  },
  billItems: ExtractedBillItem[]
): { costPrice: number | null; matchedLine?: ExtractedBillItem; uncertain: boolean; reason?: string } {
  if (billItems.length === 0) {
    return { costPrice: null, uncertain: false };
  }

  const groupTokens = normalizeMatchTokens(
    `${group.formattedModelName} ${group.officialFullName} ${group.modelCode}`
  ).filter(t => t.length >= 2 && !BRAND_PREFIXES.includes(t));

  let bestScore = -1;
  let bestBill: ExtractedBillItem | undefined;

  for (const b of billItems) {
    const billNameNorm = stripCompanyBrandAndUpper(
      `${b.rawName} ${b.modelHint}`,
      b.brandHint || group.brand
    );
    const billTokens = normalizeMatchTokens(`${billNameNorm} ${b.rawLine}`);
    let score = 0;

    for (const gt of groupTokens) {
      if (billTokens.includes(gt)) {
        score += gt.length >= 3 ? 4 : 2;
      } else if (billTokens.some(bt => bt.includes(gt) || gt.includes(bt))) {
        score += 2;
      }
    }

    if (group.formattedModelName && billNameNorm) {
      if (billNameNorm === group.formattedModelName) score += 12;
      else if (billNameNorm.includes(group.formattedModelName) || group.formattedModelName.includes(billNameNorm)) {
        score += 7;
      }
    }

    if (group.ram && b.ramHint) {
      if (group.ram === b.ramHint) score += 4;
      else score -= 3;
    }
    if (group.storage && b.storageHint) {
      if (group.storage === b.storageHint) score += 4;
      else score -= 3;
    }

    if (score > bestScore) {
      bestScore = score;
      bestBill = b;
    }
  }

  if (!bestBill || bestScore < 4) {
    return {
      costPrice: null,
      uncertain: true,
      reason: 'Could not confidently match this model on the uploaded supplier bill — please enter Cost Price.',
    };
  }

  if (bestBill.unclearCost || bestBill.costPrice === null) {
    return {
      costPrice: null,
      matchedLine: bestBill,
      uncertain: true,
      reason: bestBill.unclearReason || `Cost price on bill line "${bestBill.rawLine || bestBill.rawName}" was unclear.`,
    };
  }

  return {
    costPrice: bestBill.costPrice,
    matchedLine: bestBill,
    uncertain: false,
  };
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '30mb' }));

  app.post('/api/inward/analyze-photos', async (req, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(500).json({
          error: 'Server Gemini API key is missing. Set GEMINI_API_KEY in environment.',
        });
      }

      const rawStickers = Array.isArray(req.body?.stickerImages) ? req.body.stickerImages : [];
      const rawBills = Array.isArray(req.body?.billImages) ? req.body.billImages : [];

      if (rawStickers.length === 0) {
        return res.status(400).json({
          error: 'Please add at least one mobile box sticker photo to scan.',
        });
      }

      const parsedStickers = rawStickers
        .map((s: any, idx: number) => {
          const parsed = parseDataUrl(String(s?.dataUrl || s || ''));
          return parsed ? { imageIndex: idx, ...parsed } : null;
        })
        .filter(Boolean) as Array<{ imageIndex: number; mimeType: string; data: string }>;

      const parsedBills = rawBills
        .map((b: any, idx: number) => {
          const parsed = parseDataUrl(String(b?.dataUrl || b || ''));
          return parsed ? { billImageIndex: idx, ...parsed } : null;
        })
        .filter(Boolean) as Array<{ billImageIndex: number; mimeType: string; data: string }>;

      if (parsedStickers.length === 0) {
        return res.status(400).json({
          error: 'Invalid sticker image format. Please upload JPG or PNG photos.',
        });
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      // Step 1: Extract sticker details & bill cost lines sequentially to avoid free-tier RPM spikes
      const stickerBatches: Array<Array<{ imageIndex: number; mimeType: string; data: string }>> = [];
      for (let i = 0; i < parsedStickers.length; i += 5) {
        stickerBatches.push(parsedStickers.slice(i, i + 5));
      }

      const stickerBatchResults: ExtractedSticker[][] = [];
      for (const batch of stickerBatches) {
        stickerBatchResults.push(await extractStickersBatch(ai, batch));
      }
      const billItems = await extractBillBatch(ai, parsedBills);

      const extractedStickers = stickerBatchResults
        .flat()
        .sort((a, b) => a.imageIndex - b.imageIndex);

      // Fill placeholder for any image index that Gemini omitted
      for (const sImg of parsedStickers) {
        if (!extractedStickers.some(st => st.imageIndex === sImg.imageIndex)) {
          extractedStickers.push({
            imageIndex: sImg.imageIndex,
            brand: '',
            modelCode: '',
            rawModelText: '',
            ram: '',
            storage: '',
            color: '',
            imei1: '',
            isReadable: false,
            confidence: 'low',
            unclearFields: ['all'],
            unclearReason: `Sticker photo #${sImg.imageIndex + 1} could not be read. Please retake or fill manually.`,
          });
        }
      }
      extractedStickers.sort((a, b) => a.imageIndex - b.imageIndex);

      // Step 2: Search Grounding to resolve model codes into official marketing names
      const uniqueQueriesMap = new Map<
        string,
        { queryKey: string; brand: string; modelCode: string; rawModelText: string }
      >();

      for (const st of extractedStickers) {
        if (!st.modelCode && !st.rawModelText) continue;
        const queryKey = `${st.brand}:::${st.modelCode || st.rawModelText}`;
        if (!uniqueQueriesMap.has(queryKey)) {
          uniqueQueriesMap.set(queryKey, {
            queryKey,
            brand: st.brand,
            modelCode: st.modelCode || st.rawModelText,
            rawModelText: st.rawModelText,
          });
        }
      }

      const modelResolutions = await resolveModelCodesWithSearch(
        ai,
        Array.from(uniqueQueriesMap.values())
      );

      // Enrich each sticker and group identical Model + RAM + Storage + Color rows
      const enrichedStickers = extractedStickers.map(st => {
        const queryKey = `${st.brand}:::${st.modelCode || st.rawModelText}`;
        const resInfo = modelResolutions.get(queryKey);
        const formattedModelName =
          resInfo?.formattedModelName ||
          stripCompanyBrandAndUpper(st.rawModelText || st.modelCode, st.brand);

        const reviewReasons: string[] = [];
        if (st.unclearReason) reviewReasons.push(st.unclearReason);
        if (!formattedModelName) reviewReasons.push('Model name could not be identified.');
        if (resInfo?.uncertain) {
          reviewReasons.push(
            resInfo.reason ||
              `Model code "${st.modelCode || st.rawModelText}" has multiple possible matches — please confirm.`
          );
        }
        if (!st.color) reviewReasons.push('Color is missing or unreadable.');
        if (!/^\d{15}$/.test(st.imei1)) {
          reviewReasons.push('1st IMEI is missing or not 15 digits.');
        }

        return {
          ...st,
          officialFullName: resInfo?.officialFullName || st.rawModelText || st.modelCode,
          formattedModelName,
          uncertainModel: Boolean(resInfo?.uncertain) || !formattedModelName,
          modelCandidates: resInfo?.candidates || (formattedModelName ? [formattedModelName] : []),
          searchSources: resInfo?.sources || [],
          needsReview:
            !st.isReadable ||
            st.confidence !== 'high' ||
            st.unclearFields.length > 0 ||
            Boolean(resInfo?.uncertain) ||
            !formattedModelName ||
            !/^\d{15}$/.test(st.imei1),
          reviewReasons: Array.from(new Set(reviewReasons.filter(Boolean))),
        };
      });

      const groupMap = new Map<
        string,
        {
          groupId: string;
          brand: string;
          modelCode: string;
          officialFullName: string;
          formattedModelName: string;
          ram: string;
          storage: string;
          color: string;
          imeis: string[];
          stickerIndices: number[];
          modelCandidates: string[];
          searchSources: Array<{ title: string; uri: string }>;
          needsReview: boolean;
          reviewReasons: string[];
          costPrice: number | null;
          matchedBillLine?: string;
        }
      >();

      for (const st of enrichedStickers) {
        const modelKey = st.formattedModelName || st.modelCode || `UNKNOWN-${st.imageIndex}`;
        const key = `${modelKey}:::${st.ram}:::${st.storage}:::${st.color}`;
        let group = groupMap.get(key);
        if (!group) {
          group = {
            groupId: `GRP-${groupMap.size + 1}`,
            brand: st.brand,
            modelCode: st.modelCode,
            officialFullName: st.officialFullName,
            formattedModelName: st.formattedModelName,
            ram: st.ram,
            storage: st.storage,
            color: st.color,
            imeis: [],
            stickerIndices: [],
            modelCandidates: st.modelCandidates,
            searchSources: st.searchSources,
            needsReview: false,
            reviewReasons: [],
            costPrice: null,
          };
          groupMap.set(key, group);
        }

        group.stickerIndices.push(st.imageIndex);
        group.imeis.push(st.imei1 || '');
        if (st.needsReview) group.needsReview = true;
        for (const r of st.reviewReasons) {
          if (!group.reviewReasons.includes(r)) {
            group.reviewReasons.push(
              enrichedStickers.length > 1 ? `Photo #${st.imageIndex + 1}: ${r}` : r
            );
          }
        }
      }

      const groupedRows = Array.from(groupMap.values()).map(group => {
        const billMatch = matchBillItemForGroup(group, billItems);
        const reasons = [...group.reviewReasons];
        let needsReview = group.needsReview;

        if (parsedBills.length > 0 && (billMatch.uncertain || billMatch.costPrice === null)) {
          needsReview = true;
          if (billMatch.reason && !reasons.includes(billMatch.reason)) {
            reasons.push(billMatch.reason);
          }
        }

        return {
          ...group,
          qty: Math.max(1, group.stickerIndices.length),
          costPrice: billMatch.costPrice,
          matchedBillLine: billMatch.matchedLine?.rawLine || billMatch.matchedLine?.rawName || undefined,
          needsReview,
          reviewReasons: reasons,
        };
      });

      return res.json({
        stickers: enrichedStickers,
        billItems,
        groupedRows,
      });
    } catch (err: any) {
      const formattedErr = formatReadableGeminiError(err);
      return res.status(formattedErr.status).json({
        error: formattedErr.message,
      });
    }
  });

  app.all('/api/*', (_req, res) => {
    return res.status(404).json({ error: 'API route not found.' });
  });

  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api/')) {
      const formattedErr = formatReadableGeminiError(err);
      const status = Number(err?.status || err?.statusCode || formattedErr.status || 500);
      return res.status(status >= 400 && status < 600 ? status : 500).json({
        error: formattedErr.message,
      });
    }
    return next(err);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
