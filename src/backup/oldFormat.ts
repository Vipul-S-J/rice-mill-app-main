/**
 * Reads a backup made by the OLD rice-mill app (backupVersion 3, quintal based records) and turns it into the
 * current database layout. Nothing is guessed silently: every assumption is returned in `notes` and shown to the
 * owner before anything is restored. Ids are derived from the old ids, so importing the same file twice with
 * "Merge" never creates duplicates.
 */
import type {
  Category, CashbookEntry, Database, DispatchEntry, ExpenseEntry, HullingEntry, LabourEntry, Party, PartyType, Payment,
  PurchaseEntry, PurchaseLine, SaleEntry, SaleLine, StockAdjustment, TradingEntry, TradingItem, Variety, BagMovement, AuditLog,
} from '../types';
import { computeStock, migrateDB, newDB } from '../db';

export interface ConvertResult { db: Database; notes: string[]; checksum: 'ok' | 'mismatch' | 'none' }

/** True when the parsed JSON looks like a backup from the old app. */
export function isOldBackup(raw: any): boolean {
  const d = raw?.data;
  return !!raw && typeof raw.backupVersion === 'number' && !!d && typeof d === 'object'
    && Array.isArray(d.parties) && (Array.isArray(d.hulling_entries) || Array.isArray(d.paddy_purchases));
}

// ---------- small sync SHA-256 (the old file carries a checksum of its data block) ----------
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
export function sha256Hex(text: string): string {
  const msg = new TextEncoder().encode(text);
  const len = msg.length;
  const total = (((len + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(total);
  buf.set(msg); buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor((len * 8) / 4294967296), false);
  dv.setUint32(total - 4, (len * 8) >>> 0, false);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = Array.from(h);
    for (let i = 0; i < 64; i++) {
      const S1 = rr(e, 6) ^ rr(e, 11) ^ rr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rr(a, 2) ^ rr(a, 13) ^ rr(a, 22);
      const mj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + mj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return Array.from(h).map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
}
/** The old app hashed the raw text of its "data" block. Returns 'none' when that block cannot be located. */
export function checkOldChecksum(text: string, expected: unknown): 'ok' | 'mismatch' | 'none' {
  if (typeof expected !== 'string' || !expected) return 'none';
  const t = text.replace(/^\uFEFF/, '');
  const i = t.indexOf('"data":');
  const j = t.lastIndexOf('}');
  if (i < 0 || j < 0) return 'none';
  return sha256Hex(t.slice(i + 7, j)) === expected.toLowerCase() ? 'ok' : 'mismatch';
}

// ---------- helpers ----------
const num = (v: any) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
/** quintals (old app unit) to kg, without float noise */
const kg = (qtl: any) => Math.round(num(qtl) * 100 * 1000) / 1000;
const norm = (s: any) => String(s ?? '').replace(/\s+/g, ' ').trim();
const day = (v: any) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '2000-01-01');
const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); };
const slug = (s: string) => norm(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24);
const created = (r: any, d: string) => (typeof r?.createdAt === 'string' && r.createdAt ? r.createdAt : `${d}T00:00:00.000Z`);
const pad4 = (n: number) => String(n).padStart(4, '0');
const byDateId = (a: any, b: any) => day(a.date).localeCompare(day(b.date)) || num(a.id) - num(b.id);
/** old "Paid" rows often keep a 50 paise balance (amount rounded down when paid): treat that as rounding, not as money owed */
function roundFields(base: number, total: number, paid: number, status: any) {
  let final = r2(total);
  if (String(status).toLowerCase() === 'paid' && paid > 0 && Math.abs(total - paid) < 1) final = r2(paid);
  return { roundOriginal: r2(base), roundAdjustment: r2(final - r2(base)), finalTotal: final };
}

export function convertOldBackup(raw: any, text?: string): ConvertResult {
  const d = raw.data;
  const list = (k: string): any[] => (Array.isArray(d[k]) ? d[k] : []);
  const notes: string[] = [];
  const stampNow = typeof raw.timestamp === 'string' ? raw.timestamp : new Date().toISOString();
  const base = newDB();
  const settingsKv: Record<string, any> = {};
  for (const s of list('settings')) if (s && typeof s.key === 'string') settingsKv[s.key] = s.value;

  const db: Database = { ...base, varieties: [], categories: base.categories.map(c => ({ ...c })), tradingItems: [] };
  const cashbook: CashbookEntry[] = [];

  // ----- people: every name used anywhere becomes one customer/supplier (same spelling = same person) -----
  const parties = new Map<string, Party>();
  const partyFor = (rawName: any, type: PartyType, fallback = 'No Name'): string => {
    const name = norm(rawName) || fallback;
    const k = name.toLowerCase();
    let p = parties.get(k);
    if (!p) {
      p = { id: `old-p-${slug(name)}-${hash(k)}`, name, types: [], openingBalance: 0, active: true, createdAt: stampNow, updatedAt: stampNow };
      parties.set(k, p);
    }
    if (!p.types.includes(type)) p.types.push(type);
    return p.id;
  };
  for (const op of list('parties')) {
    const name = norm(op.name); if (!name) continue;
    const k = name.toLowerCase();
    if (parties.has(k)) continue;
    const gst = norm(op.gstin);
    parties.set(k, {
      id: `old-p-${slug(name)}-${hash(k)}`, name, types: [], phone: norm(op.phone) || undefined, address: norm(op.address) || undefined,
      openingBalance: r2(num(op.openingBalance)), notes: gst ? `GSTIN: ${gst}` : undefined, active: true,
      createdAt: created(op, day(op.createdAt)), updatedAt: stampNow,
    });
  }

  // ----- payments + their cashbook lines -----
  const payOf = (key: string, date: string, amount: number, mode: any, createdAt: string): Payment[] =>
    amount > 0.004 ? [{ id: `old-pay-${key}`, date, amount: r2(amount), mode: norm(mode) || 'Cash', createdAt }] : [];
  const cash = (p: Payment[], type: 'receipt' | 'payment', module: string, entryId: string, what: string, partyId?: string) => {
    for (const x of p) cashbook.push({ id: `old-cb-${x.id}`, date: x.date, type, mode: x.mode, amount: x.amount, description: `${what} payment`, linkedModule: module, linkedEntryId: entryId, partyId, createdAt: x.createdAt });
  };

  // ----- varieties -----
  const paddySizeUse = new Map<string, Record<string, number>>();
  const paddyVars = new Map<string, Variety>();
  const paddyVarFor = (oldId: any, name: any, color: any): string => {
    const key = String(oldId ?? '');
    const have = paddyVars.get(key);
    if (have) return have.id;
    const nm = norm(name) || 'Unknown'; const col = norm(color);
    const v: Variety = { id: `old-pv-${key || hash(nm + col)}`, name: col ? `${nm} (${col})` : nm, category: 'small', usage: ['paddy'], active: true };
    paddyVars.set(key || hash(nm + col), v);
    return v.id;
  };
  for (const v of list('paddy_varieties')) paddyVarFor(v.id, v.name, v.color);
  const riceVars = new Map<string, Variety>();
  const riceVarFor = (oldId: any, name: any): string | undefined => {
    const key = oldId == null || oldId === '' ? '' : String(oldId);
    if (!key && !norm(name)) return undefined;
    const k = key || `n-${hash(norm(name).toLowerCase())}`;
    const have = riceVars.get(k);
    if (have) return have.id;
    const v: Variety = { id: `old-rv-${k}`, name: norm(name) || 'Rice', category: 'other', usage: ['rice'], active: true };
    riceVars.set(k, v);
    return v.id;
  };
  for (const v of list('rice_varieties')) riceVarFor(v.id, v.name);

  // ----- hulling -----
  const hullSorted = [...list('hulling_entries')].sort(byDateId);
  const hulling: HullingEntry[] = hullSorted.map((r, i) => {
    const date = day(r.date), cr = created(r, date), id = `old-hul-${r.id}`;
    const qtyKg = kg(r.qty), baseAmt = r2(num(r.qty) * num(r.rate)), tax = r2(num(r.cgst) + num(r.sgst));
    const total = r2(num(r.total));
    const rf = tax > 0 ? { roundOriginal: total, roundAdjustment: 0, finalTotal: total } : roundFields(baseAmt, total, num(r.received), r.paymentStatus);
    const taxable = tax > 0 ? (r.gstInclusive ? r2(total - tax) : baseAmt) : baseAmt;
    const payments = payOf(`hul-${r.id}`, date, num(r.received), r.paymentMode, cr);
    const e: HullingEntry = {
      id, receiptNumber: `HUL-${pad4(i + 1)}`, date, partyId: partyFor(r.customerName, 'customer'), vehicleNumber: norm(r.vehicleNo) || undefined,
      bagsCount: num(r.bags) || undefined, quantityKg: qtyKg, ratePerQtl: num(r.rate),
      gstMode: tax > 0 ? (r.gstInclusive ? 'inclusive' : 'exclusive') : 'none', gstRate: tax > 0 && taxable > 0 ? Math.round((tax / taxable) * 1000) / 10 : 0,
      baseAmount: baseAmt, taxableAmount: taxable, cgst: r2(num(r.cgst)), sgst: r2(num(r.sgst)), totalTax: tax, ...rf,
      manualOverrides: {}, payments, createdAt: cr, updatedAt: cr,
    };
    cash(payments, 'receipt', 'Hulling', id, `Hulling #${e.receiptNumber}`, e.partyId);
    return e;
  });
  db.hulling = hulling;

  // ----- paddy purchases (+ bags the mill gave back) -----
  const purchSorted = [...list('paddy_purchases')].sort(byDateId);
  const lineKeyToIdx = new Map<string, { id: string; idx: number; varietyId: string }>();
  const purchases: PurchaseEntry[] = purchSorted.map((r, i) => {
    const date = day(r.date), cr = created(r, date), id = `old-pur-${r.id}`;
    const srcLines: any[] = Array.isArray(r.varietyLines) && r.varietyLines.length ? r.varietyLines
      : [{ varietyId: r.varietyId, varietyName: r.varietyName, paddyColor: r.paddyColor, bags: r.bags, qty: r.qty, rate: r.rate, total: r.total, paddySize: r.paddySize }];
    const lines: PurchaseLine[] = srcLines.map((l, li) => {
      const vid = paddyVarFor(l.varietyId, l.varietyName, l.paddyColor);
      const size = String(l.paddySize || r.paddySize).toLowerCase() === 'big' ? 'big' : 'small';
      const u = paddySizeUse.get(vid) || {}; u[size] = (u[size] || 0) + num(l.qty); paddySizeUse.set(vid, u);
      lineKeyToIdx.set(`${r.id}:${l.varietyId}`, { id, idx: li, varietyId: vid });
      return { id: `old-pl-${r.id}-${li}`, varietyId: vid, size, bags: num(l.bags) || undefined, qtyKg: kg(l.qty), ratePerQtl: num(l.rate), amount: r2(num(l.total)) };
    });
    const baseAmt = r2(lines.reduce((s, l) => s + l.amount, 0));
    const netKg = r2(lines.reduce((s, l) => s + l.qtyKg, 0));
    const total = r2(num(r.total));
    const payments = payOf(`pur-${r.id}`, date, num(r.paid), r.paymentMode, cr);
    // bags: the farmer brought `bags`; some were handed back at purchase, the rest later. The old app's own pending count is kept exactly.
    const bags = num(r.bags), type = String(r.bagReturnType || 'none').toLowerCase();
    let initNew = 0, initOld = 0;
    if (type === 'new') initNew = num(r.bagReturnQty); else if (type === 'old') initOld = num(r.bagReturnQty);
    else if (type === 'mixed') { initNew = num(r.bagReturnNewQty); initOld = num(r.bagReturnOldQty); }
    const first: BagMovement = {
      id: `old-bm-${r.id}-0`, date, bagsReceived: bags || undefined, newBagsIssued: initNew || undefined, oldBagsIssued: initOld || undefined,
      bagUnitCost: num(r.bagReturnCostPer) || undefined, chargeCustomer: false, newBagLoss: num(r.bagReturnLoss) || undefined,
      givenType: initNew && initOld ? 'mixed' : initNew ? 'new' : initOld ? 'old' : 'none', createdAt: cr,
    };
    const movs: BagMovement[] = [first];
    const appPending = bags - initNew - initOld;
    const oldPending = r.pendingBagsNew != null || r.pendingBagsOld != null ? num(r.pendingBagsNew) + num(r.pendingBagsOld) : Math.max(0, appPending);
    const hist: any[] = Array.isArray(r.bagReturnHistory) ? r.bagReturnHistory : [];
    const lastDate = day(hist.length ? hist[hist.length - 1].date : date);
    if (appPending > oldPending) {
      const extra = appPending - oldPending;
      movs.push({ id: `old-bm-${r.id}-1`, date: lastDate, ...(type === 'new' ? { newBagsReturned: extra } : { oldBagsReturned: extra }), createdAt: cr });
    } else if (appPending < oldPending) {
      movs.push({ id: `old-bm-${r.id}-adj`, date, manualAdjustment: oldPending - appPending, manualAdjustmentReason: 'Imported from the old app: its bag count differed from the bags recorded', createdAt: cr });
    }
    const e: PurchaseEntry = {
      id, voucherNumber: `PUR-${pad4(i + 1)}`, date, partyId: partyFor(r.farmerName, 'supplier'), vehicleNumber: norm(r.vehicleNo) || undefined,
      varietyId: lines[0].varietyId, lines, grossKg: netKg, tareKg: 0, bagWeightKg: 0, otherDeductionsKg: 0, moistureDeductionKg: 0, netKg,
      billableQtl: r2(netKg / 100), ratePerQtl: netKg > 0 ? r2(baseAmt / (netKg / 100)) : 0, baseAmount: baseAmt,
      gstMode: 'none', gstRate: 0, taxableAmount: baseAmt, cgst: 0, sgst: 0, totalTax: 0,
      ...roundFields(baseAmt, total, num(r.paid), r.paymentStatus), manualOverrides: {}, payments, bagMovements: movs, createdAt: cr, updatedAt: cr,
    };
    cash(payments, 'payment', 'Purchase', id, `Purchase #${e.voucherNumber}`, e.partyId);
    return e;
  });
  db.purchases = purchases;
  for (const [vid, u] of paddySizeUse) {
    const v = [...paddyVars.values()].find(x => x.id === vid);
    if (v) v.category = (u.big || 0) > (u.small || 0) ? 'big' : 'small';
  }
  const varietiesBothSizes = [...paddySizeUse.entries()].filter(([, u]) => (u.big || 0) > 0 && (u.small || 0) > 0).length;
  if (varietiesBothSizes) notes.push(`${varietiesBothSizes} paddy variety(ies) were bought as both Small and Big. They are listed under the size used most.`);

  // ----- sales (paddy, rice, bran, other, husk) -----
  const SALE_KINDS: { key: string; productId: string }[] = [
    { key: 'paddy_sales', productId: 'pr_paddy' }, { key: 'rice_sales', productId: 'pr_rice' }, { key: 'bran_sales', productId: 'pr_bran' },
    { key: 'husk_sales', productId: 'pr_husk' }, { key: 'misc_sales', productId: 'pr_other' },
  ];
  const allSales = SALE_KINDS.flatMap(k => list(k.key).map(r => ({ r, k })))
    .sort((a, b) => day(a.r.date).localeCompare(day(b.r.date)) || String(a.r.createdAt || '').localeCompare(String(b.r.createdAt || '')) || num(a.r.id) - num(b.r.id));
  let latestRice: { date: string; varietyId: string } | null = null;
  let sumBags25 = 0, sumBags10 = 0;
  const sales: SaleEntry[] = allSales.map(({ r, k }, i) => {
    const date = day(r.date), cr = created(r, date), id = `old-sal-${k.productId.slice(3)}-${r.id}`;
    const byPiece = String(r.rateMode).toLowerCase() === 'pcs';
    const unitOf = (mode: any): 'qtl' | 'kg' => (String(mode).toLowerCase() === 'kg' ? 'kg' : 'qtl');
    let lines: SaleLine[] = [];
    if (byPiece) {
      lines = [{ id: `${id}-l0`, itemName: `${norm(r.item)} (${num(r.qty)} pcs @ ₹${num(r.rate)})`, quantityKg: 0, rate: 0, rateUnit: 'kg', amount: r2(num(r.total)) }];
    } else if (k.productId === 'pr_rice') {
      const src: any[] = Array.isArray(r.riceVarietyLines) && r.riceVarietyLines.length ? r.riceVarietyLines
        : [{ varietyId: r.riceVarietyId, varietyName: r.riceVarietyName, qty: r.qty, rate: r.rate, rateMode: r.rateMode, rateInput: r.rateInput, b25: r.bags25, b10: r.bags10, looseKg: 0 }];
      lines = src.map((l, li) => {
        const u = unitOf(l.rateMode);
        const vid = riceVarFor(l.varietyId, l.varietyName);
        sumBags25 += num(l.b25); sumBags10 += num(l.b10);
        if (vid && (!latestRice || date >= latestRice.date)) latestRice = { date, varietyId: vid };
        return {
          id: `${id}-l${li}`, varietyId: vid, quantityKg: kg(l.qty), bags25: num(l.b25) || undefined, bags10: num(l.b10) || undefined, looseKg: num(l.looseKg) || undefined,
          rate: u === 'kg' ? num(l.rateInput) : num(l.rate), rateUnit: u, amount: r2(num(l.qty) * num(l.rate)),
        };
      });
    } else {
      const u = unitOf(r.rateMode);
      lines = [{
        id: `${id}-l0`, varietyId: k.productId === 'pr_paddy' ? paddyVarFor(r.varietyId, r.varietyName, r.paddyColor) : undefined,
        itemName: k.productId === 'pr_other' ? norm(r.item) : undefined, quantityKg: kg(r.qty),
        rate: u === 'kg' ? num(r.rateInput) : num(r.rate), rateUnit: u, amount: r2(num(r.qty) * num(r.rate)),
      }];
    }
    const base = r2(lines.reduce((s, l) => s + l.amount, 0));
    const total = r2(num(r.total));
    const rf = roundFields(base || total, total, num(r.received), r.paymentStatus);
    const payments = payOf(`sal-${k.productId.slice(3)}-${r.id}`, date, num(r.received), r.paymentMode, cr);
    const e: SaleEntry = {
      id, invoiceNumber: `SAL-${pad4(i + 1)}`, date, partyId: partyFor(r.customerName, 'customer'), productId: k.productId,
      itemName: k.productId === 'pr_other' ? norm(r.item) : undefined, varietyId: lines[0].varietyId, lines,
      quantityKg: byPiece ? 0 : kg(r.qty), ratePerQtl: byPiece ? 0 : num(r.rate), gstMode: 'none', gstRate: 0,
      baseAmount: base || total, taxableAmount: base || total, cgst: 0, sgst: 0, totalTax: 0, ...rf, manualOverrides: {},
      notes: byPiece ? `${num(r.qty)} pcs @ ₹${num(r.rate)}` : undefined, payments, createdAt: cr, updatedAt: cr,
    };
    cash(payments, 'receipt', 'Sale', id, `Sale #${e.invoiceNumber}`, e.partyId);
    return e;
  });
  db.sales = sales;

  // ----- trading goods: empty bags, salt etc. + bran bought from customers -----
  const items = new Map<string, TradingItem>();
  for (const t of base.tradingItems) items.set(t.name.toLowerCase(), { ...t, rateUnits: [...t.rateUnits] });
  const itemFor = (name: any, unit: any): TradingItem => {
    const nm = norm(name) || 'Item'; const k = nm.toLowerCase();
    let it = items.get(k);
    if (!it) {
      const u = norm(unit) || 'Piece';
      it = { id: `old-ti-${slug(nm)}-${hash(k)}`, name: nm, baseUnit: u, rateUnits: [u], active: true, createdAt: stampNow, updatedAt: stampNow };
      items.set(k, it);
    }
    return it;
  };
  try { for (const n of JSON.parse(String(settingsKv.trading_items || '[]'))) if (typeof n === 'string') itemFor(n, 'Piece'); } catch { /* ignore */ }
  const trading: TradingEntry[] = [];
  const addTrade = (id: string, kind: 'buy' | 'sell', date: string, cr: string, itemName: any, qty: number, unit: any, rate: number, total: number, who: any, notes?: string, payments?: Payment[]) => {
    const it = itemFor(itemName, unit);
    const u = norm(unit) || it.baseUnit;
    const name = norm(who);
    const partyId = name && name.length <= 60 ? partyFor(name, kind === 'buy' ? 'supplier' : 'customer') : undefined;
    const t: TradingEntry = {
      id, kind, date, itemId: it.id, itemName: it.name, qty, unit: u, rate, rateUnit: u, total: r2(total),
      party: name || undefined, partyId, notes: notes || undefined, payments, createdAt: cr, updatedAt: cr,
    };
    trading.push(t);
    if (payments) cash(payments, kind === 'sell' ? 'receipt' : 'payment', 'Trading', id, `Trading ${kind === 'sell' ? 'sale' : 'purchase'}: ${it.name}`, partyId);
  };
  for (const r of list('trading_purchases')) addTrade(`old-tbuy-${r.id}`, 'buy', day(r.date), created(r, day(r.date)), r.item, num(r.qty), r.unit, num(r.rate), num(r.total), r.notes);
  for (const r of list('trading_sales')) {
    const date = day(r.date);
    addTrade(`old-tsell-${r.id}`, 'sell', date, created(r, date), r.item, num(r.qty), r.unit, num(r.rate), num(r.total), r.customerName, norm(r.note) || norm(r.notes));
  }
  for (const r of list('bran_purchases')) {
    const date = day(r.date), cr = created(r, date), id = `old-bran-${r.id}`;
    const qkg = r.qtyKg != null ? num(r.qtyKg) : String(r.unit).toLowerCase() === 'kg' ? num(r.qty) : kg(r.qty);
    const rateKg = String(r.unit).toLowerCase() === 'kg' ? num(r.rate) : qkg > 0 ? num(r.total) / qkg : 0;
    addTrade(id, 'buy', date, cr, 'Bran', qkg, 'Kg', rateKg, num(r.total), r.customerName, norm(r.vehicleNo) ? `Vehicle ${norm(r.vehicleNo)}` : undefined,
      payOf(`bran-${r.id}`, date, num(r.paid), r.paymentMode, cr));
  }
  trading.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  db.trading = trading;
  db.tradingItems = [...items.values()];

  // ----- paddy dispatch (a lorry of paddy sold to another mill) -----
  const dispatches: DispatchEntry[] = [...list('paddy_dispatches')].sort(byDateId).map((r, i) => {
    const date = day(r.date), cr = created(r, date), id = `old-dsp-${r.id}`;
    const consumed: any[] = Array.isArray(r.consumedLots) ? r.consumedLots : [];
    const allocations = consumed.map((c: any) => {
      const vid = Number(String(c.lotKey || '').split('-')[2]);
      const hit = lineKeyToIdx.get(`${c.purchaseId}:${vid}`);
      return {
        key: hit ? `${hit.id}:${hit.idx}` : `old-lot-${c.lotKey}`, varietyId: hit?.varietyId || paddyVarFor(vid, c.varietyName, ''),
        qtyKg: kg(c.usedQty), ratePerQtl: num(c.buyRate), party: norm(c.farmerName) || undefined, date: day(c.date),
      };
    });
    const rows = (Array.isArray(r.lotsSaved) ? r.lotsSaved : []).map((l: any, li: number) => {
      const rateRows = (Array.isArray(l.splits) ? l.splits : []).map((s: any) => ({ qtyKg: kg(s.qty), ratePerQtl: num(s.sellRate) }));
      const buyCost = r2((Array.isArray(l.consumedLots) ? l.consumedLots : []).reduce((s: number, c: any) => s + num(c.usedQty) * num(c.buyRate), 0));
      return { id: `old-row-${r.id}-${li}`, label: norm(l.name || l.variety), qtyKg: kg(l.qty), rateRows, revenue: r2(rateRows.reduce((s: number, x: any) => s + (x.qtyKg / 100) * x.ratePerQtl, 0)), buyCost };
    });
    const revenue = r2(num(r.totalRevenue)), expenses = r2(num(r.totalCharges));
    const payable = r2(num(r.finalPayable) || revenue - expenses);
    const selected = kg(r.netQty ?? r.qty);
    const size = String(r.paddySize).toLowerCase();
    const status = String(r.paymentStatus).toLowerCase() === 'paid' ? 'paid' : String(r.paymentStatus).toLowerCase() === 'partial' ? 'partial' : 'unpaid';
    const payments = status === 'paid' ? payOf(`dsp-${r.id}`, date, payable, r.paymentMode, cr) : [];
    const detail = {
      size: (size === 'big' ? 'big' : size === 'both' || size === 'mixed' ? 'both' : 'small') as 'small' | 'big' | 'both',
      mode: (String(r.dispatchMode) === 'manual' ? 'manual' : 'fifo') as 'fifo' | 'manual', viewMode: (String(r.sortMode) === 'customer' ? 'customer' : 'paddy') as 'paddy' | 'customer',
      sellMode: (String(r.sellingMode) === 'multi' ? 'multiple' : 'single') as 'single' | 'multiple', grossLoadKg: kg(r.loadWt), totalBags: num(r.bags),
      driverName: norm(r.driver) || undefined, vehicleOwner: norm(r.vehicleOwner) || undefined, vendorMobile: norm(r.vendorMobile) || undefined,
      emptyWeightKg: kg(r.emptyWt), netWeightKg: selected, bagWeightDedKg: 0, moistureDedKg: 0, otherWeightDedKg: kg(r.otherWtDed),
      netSaleKg: selected, billFactor: 1, buyBasis: 'actual' as const, transportRate: num(r.transportRate), vehicleCharges: num(r.vehicleCharges), loadingCharges: num(r.loadingCharges),
      labourCharges: num(r.labourCharges), deductionsRs: num(r.deductionAmt), miscCharges: num(r.miscCharges), allocations, rows,
      selectedKg: selected, revenue, buyCost: r2(num(r.buyCost)), expenses, profit: r2(num(r.profitLoss)), payable,
      paymentMode: norm(r.paymentMode) || 'Cash', paymentStatus: status as 'paid' | 'partial' | 'unpaid',
    };
    const noteBits = [norm(r.remarks), num(r.bagWtDed) ? `Old app bag-weight note: ${num(r.bagWtDed)} Qtl (not deducted from the bill)` : '', norm(r.dispatchLabel) ? `Old label ${norm(r.dispatchLabel)}` : ''].filter(Boolean);
    const e: DispatchEntry = {
      id, dispatchNumber: `DSP-${pad4(i + 1)}`, date, partyId: partyFor(r.recipient, 'customer'), vehicleNumber: norm(r.vehicleNo) || undefined, productId: 'pr_paddy',
      varietyId: allocations[0]?.varietyId, grossKg: kg(r.loadWt), tareKg: kg(r.emptyWt), bagWeightKg: 0, otherDeductionsKg: kg(r.otherWtDed), netKg: selected,
      billableQtl: r2(selected / 100), ratePerQtl: selected > 0 ? r2(revenue / (selected / 100)) : 0, baseAmount: revenue,
      transportCost: 0, loadingCost: num(r.loadingCharges), unloadingCost: 0, driverBata: 0, snacksCost: 0,
      otherCosts: r2(num(r.vehicleCharges) + num(r.labourCharges) + num(r.deductionAmt) + num(r.miscCharges)), totalCosts: expenses,
      gstMode: 'none', gstRate: 0, taxableAmount: revenue, cgst: 0, sgst: 0, totalTax: 0, roundOriginal: revenue, roundAdjustment: 0, finalTotal: revenue,
      manualOverrides: {}, notes: noteBits.join(' · ') || undefined, payments, paddy: detail, createdAt: cr, updatedAt: cr,
    };
    cash(payments, 'receipt', 'Dispatch', id, `Dispatch #${e.dispatchNumber}`, e.partyId);
    return e;
  });
  db.dispatches = dispatches;
  if (dispatches.length && dispatches.some(x => x.paddy && x.paddy.payable !== x.finalTotal))
    notes.push('Paddy dispatch: the buyer paid the selling amount minus the vehicle charges (as in the old app), so the amount receivable is the old “final payable”.');

  // ----- hulling labour wages -----
  const labour: LabourEntry[] = list('labour_register').map(r => {
    const date = day(r.date), cr = created(r, date), id = `old-lab-${r.id}`;
    const total = r2(num(r.total));
    const payments = payOf(`lab-${r.id}`, date, total, r.paymentMode, cr);
    const e: LabourEntry = {
      id, date, workerPartyId: partyFor(r.workerName, 'worker'), workType: 'Hulling', wageType: 'per-qtl', calcMode: 'manual',
      fromDate: day(r.fromDate), toDate: day(r.toDate), absentDates: Array.isArray(r.absentDates) ? r.absentDates : [],
      quantityQtl: r2(num(r.hullQty)), ratePerQtl: num(r.rate), totalAmount: total, payments, createdAt: cr, updatedAt: cr,
    };
    cash(payments, 'payment', 'Labour', id, `Labour (${e.workType})`, e.workerPartyId);
    return e;
  });
  db.labour = labour;
  if (labour.length) notes.push(`${labour.length} hulling wage record(s): the old app did not store how much was paid, so they are marked fully paid.`);

  // ----- expenses -----
  const catFor = (name: any): string => {
    const nm = norm(name) || 'Other';
    const hit = db.categories.find(c => c.type === 'expense' && c.name.toLowerCase() === nm.toLowerCase());
    if (hit) return hit.id;
    const c: Category = { id: `old-cat-${slug(nm)}-${hash(nm.toLowerCase())}`, name: nm, type: 'expense', active: true };
    db.categories.push(c);
    return c.id;
  };
  db.expenses = list('expenses').map(r => {
    const date = day(r.date), cr = created(r, date), id = `old-exp-${r.id}`;
    const amt = r2(num(r.amount));
    const payments = payOf(`exp-${r.id}`, date, amt, 'Cash', cr);
    const desc = norm(r.description);
    const e: ExpenseEntry = {
      id, date, categoryId: catFor(r.category), payee: desc && desc.length <= 40 ? desc : undefined, amount: amt, mode: 'Cash', isPaid: true,
      notes: desc || undefined, payments, createdAt: cr, updatedAt: cr,
    };
    cash(payments, 'payment', 'Expense', id, `Expense: ${norm(r.category) || 'Other'}`);
    return e;
  });

  // ----- history log -----
  const actionOf = (a: any): AuditLog['action'] => ({ CREATED: 'create', EDITED: 'edit', DELETED: 'delete', PAYMENT: 'payment', BAG_RETURN: 'adjustment' } as Record<string, AuditLog['action']>)[String(a).toUpperCase()] || 'edit';
  const logs: AuditLog[] = list('audit_logs').map(a => ({
    id: `old-log-${a.id}`, timestamp: typeof a.timestamp === 'string' ? a.timestamp : stampNow, action: actionOf(a.action), module: norm(a.module) || 'Old app',
    entryId: a.recordId != null ? String(a.recordId) : undefined, description: norm(a.details) || `${a.action} ${a.module}`,
  }));
  logs.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  db.auditLog = logs.slice(0, 1990);
  db.auditLog.unshift({ id: `old-log-import-${hash(String(raw.checksum || stampNow))}`, timestamp: new Date().toISOString(), action: 'import', module: 'Backup', description: `Imported from an old-app backup made ${stampNow.slice(0, 10)} (app ${raw.appVersion || '?'})` });

  // ----- mill details -----
  const phones = [settingsKv.mobile, settingsKv.mobile2].map(norm).filter(Boolean).join(', ');
  db.settings = {
    ...base.settings,
    millName: norm(settingsKv.mill_name) || base.settings.millName, address: norm(settingsKv.address) || base.settings.address, phone: phones,
    gstin: norm(settingsKv.gst) || undefined, logo: typeof settingsKv.logo === 'string' && settingsKv.logo.startsWith('data:image') ? settingsKv.logo : undefined,
    nextNumbers: { hulling: hulling.length + 1, purchase: purchases.length + 1, dispatch: dispatches.length + 1, sale: sales.length + 1, batch: 1 },
  };

  // ----- masters and people -----
  db.varieties = [...paddyVars.values(), ...riceVars.values()];
  for (const p of parties.values()) if (!p.types.length) p.types = ['customer'];
  db.parties = [...parties.values()].sort((a, b) => a.name.localeCompare(b.name));
  db.cashbook = cashbook.sort((a, b) => b.date.localeCompare(a.date));
  db.stockAdjustments = [];

  // ----- stock: the old app did not record rice/bran production or packing-bag stock, so opening balances are added -----
  const st = computeStock(db);
  const adjDate = day(settingsKv.rice_tracking_start || settingsKv.bran_tracking_start) !== '2000-01-01'
    ? day(settingsKv.rice_tracking_start || settingsKv.bran_tracking_start)
    : [...hulling, ...purchases, ...sales].map(x => x.date).sort()[0] || day(stampNow);
  const adjs: StockAdjustment[] = [];
  const addAdj = (key: string, a: Omit<StockAdjustment, 'id' | 'date' | 'createdAt' | 'reason'>, reason = 'Opening stock brought from the old app') => {
    adjs.push({ id: `old-adj-${key}`, date: adjDate, createdAt: stampNow, reason, ...a });
  };
  const lines: string[] = [];
  const riceBefore = Object.entries(st.riceByVariety);
  for (const [vid, q] of riceBefore) if (q < -0.005) addAdj(`rice-${vid}`, { itemType: 'rice', varietyId: vid, quantityKg: r2(-q) });
  const riceNow = riceBefore.reduce((s, [, q]) => s + Math.max(q, 0), 0);
  const riceTarget = settingsKv.stock_rice != null ? Math.round(num(settingsKv.stock_rice) * 100 * 100) / 100 : null;
  const lr = latestRice as { date: string; varietyId: string } | null;
  if (riceTarget != null && lr && riceTarget - riceNow > 0.005) addAdj('rice-left', { itemType: 'rice', varietyId: lr.varietyId, quantityKg: r2(riceTarget - riceNow) }, 'Rice left in stock according to the old app');
  if (riceTarget != null) lines.push(`Rice stock set to ${r2(riceTarget / 100)} Qtl (the old app's figure). It did not record rice production, so sales were balanced with opening stock.`);
  const branTarget = settingsKv.stock_bran != null ? Math.round(num(settingsKv.stock_bran) * 100 * 100) / 100 : 0;
  if (Math.abs(branTarget - st.branKg) > 0.005) addAdj('bran', { itemType: 'bran', quantityKg: r2(branTarget - st.branKg) });
  const b25 = num(settingsKv.bag_stock_25kg), b10 = num(settingsKv.bag_stock_10kg);
  if (Math.abs(b25 - st.riceBags25) > 0.5) addAdj('ricebag25', { itemType: 'rice-bag-25', quantityBags: b25 - st.riceBags25 });
  if (Math.abs(b10 - st.riceBags10) > 0.5) addAdj('ricebag10', { itemType: 'rice-bag-10', quantityBags: b10 - st.riceBags10 });
  if (st.newBags < -0.5) {
    const cost = purchSorted.map(r => num(r.bagReturnCostPer)).find(x => x > 0) || 0;
    addAdj('newbags', { itemType: 'new-bags', quantityBags: Math.round(-st.newBags), unitCost: cost || undefined }, 'New bags given to farmers (their cost was tracked as Trading in the old app)');
  }
  db.stockAdjustments = adjs;
  notes.push(...lines);
  const paddyNow = Object.values(st.paddyByVariety).reduce((s, q) => s + q, 0);
  const oldPaddy = num(settingsKv.stock_paddy) * 100;
  if (settingsKv.stock_paddy != null && Math.abs(oldPaddy - paddyNow) > 50)
    notes.push(`Paddy stock: the records add up to ${r2(paddyNow / 100)} Qtl, but the old app's saved figure was ${r2(oldPaddy / 100)} Qtl (its own small/big figures did not add up to that either). The records were used. Compare with the real stock and fix any difference with Stock Adjustment.`);
  const negPaddy = Object.entries(st.paddyByVariety).filter(([, q]) => q < -0.5).length;
  if (negPaddy) notes.push(`${negPaddy} paddy variety(ies) show less than zero stock from the old records. Check them in Stock.`);

  // ----- final checks and wrap-up -----
  const chk = text ? checkOldChecksum(text, raw.checksum) : 'none';
  if (chk === 'mismatch') notes.unshift('⚠ The file’s checksum does not match. It may have been edited or damaged. Check the numbers after restoring.');
  notes.push('Payments in the old app have no separate dates, so each payment is dated on its bill. Receipt/voucher numbers were created fresh in date order.');
  const out = migrateDB(JSON.parse(JSON.stringify(db)));
  return { db: out, notes, checksum: chk };
}
