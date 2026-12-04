/** Замер точности OCR: Tesseract и PP-OCRv6, старые 2 фото и 9 реальных. Запуск из web: npx vite-node scripts/ocr-bench.ts */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { MONITOR_FIELDS, MACHINE_FIELDS, UMEC12_REGIONS, WATO35_REGIONS, type DeviceField, type FieldRegion } from '../src/core/devices.ts';
import { normalizedQuadToPixels, outputSizeForQuad, resizeBilinear, warpPerspective, type Pix, type Quad } from '../src/core/geom.ts';
import * as OCR from '../src/core/ocr.ts';
import { inferPaddleRec, loadPaddleNode } from '../src/core/paddleRecInfer.ts';

const DIR = process.env.BENCH_PHOTOS ?? '/workspace/anesthesia-chart/ocr-bench/photos';
const REAL = join(DIR, 'real-20261204');
const JITTER = Number(process.env.BENCH_JITTER ?? 6);
const ENGINES = (process.env.BENCH_ENGINE ?? 'tess,paddle').split(',').map(s => s.trim()).filter(Boolean);
const q1600 = (a: number[]): Quad => ({ tl: { x: a[0] / 1600, y: a[1] / 1200 }, tr: { x: a[2] / 1600, y: a[3] / 1200 }, br: { x: a[4] / 1600, y: a[5] / 1200 }, bl: { x: a[6] / 1600, y: a[7] / 1200 } });
const qn = (a: number[]): Quad => ({ tl: { x: a[0], y: a[1] }, tr: { x: a[2], y: a[3] }, br: { x: a[4], y: a[5] }, bl: { x: a[6], y: a[7] } });

function photo(prefix: string): string {
  const files = readdirSync(REAL).filter(f => f.startsWith(prefix) && /\.jpe?g$/i.test(f));
  if (!files.length) throw new Error(`нет фото ${prefix} в ${REAL}`);
  return join(REAL, files[0]);
}

type Job = {
  name: string;
  group: 'legacy' | 'real';
  photo: string;
  quad: Quad;
  fields: DeviceField[];
  regions: Record<string, FieldRegion>;
  truth: Record<string, number | string | null>;
  /** Поля с «?» в эталоне — печатаем, но в точность не считаем. */
  exclude?: string[];
  jitter?: boolean;
};

const jobs: Job[] = [
  { name: 'legacy-uMEC', group: 'legacy', photo: `${DIR}/umec-1.jpg`, quad: q1600([338, 438, 1098, 424, 1112, 938, 328, 948]), fields: MONITOR_FIELDS, regions: UMEC12_REGIONS, jitter: true,
    truth: { hr: 142, pr: 142, spo2: 100, etco2: 38, fico2: 0, rr: 12, t1: 23.3, t2: 38.2, nibpSys: null, nibpDia: null, nibpMap: null } },
  { name: 'legacy-WATO', group: 'legacy', photo: `${DIR}/wato-1.jpg`, quad: q1600([198, 178, 1238, 168, 1245, 932, 192, 940]), fields: MACHINE_FIELDS, regions: WATO35_REGIONS, jitter: true,
    truth: { ventMode: 'PCV', setPinsp: 10, setRr: 12, setIE: '1:2', setTslope: 0.1, setPeep: 3, pPeak: 10, pPlat: 10, peep: 3, vtInsp: 45, vtExp: 37, mv: 0.5, rrMeas: 12, fio2: 72, raw: 60, compliance: 6 } },

  { name: '0e1322-uMEC', group: 'real', photo: photo('0e1322'), fields: MONITOR_FIELDS, regions: UMEC12_REGIONS,
    quad: qn([0.210, 0.350, 0.700, 0.348, 0.705, 0.798, 0.205, 0.802]),
    truth: { hr: 142, spo2: 100, pr: 142, etco2: 38, rr: 12, fico2: 0, t1: 23.3, t2: 38.2, nibpSys: null, nibpDia: null, nibpMap: null } },
  { name: 'e057e3-uMEC', group: 'real', photo: photo('e057e3'), fields: MONITOR_FIELDS, regions: UMEC12_REGIONS,
    quad: qn([0.120, 0.210, 0.800, 0.215, 0.808, 0.838, 0.115, 0.842]),
    truth: { hr: 141, spo2: 100, pr: 143, etco2: 39, rr: 12, fico2: 0, t1: 23.3, t2: 38.2, nibpSys: null, nibpDia: null, nibpMap: null } },
  { name: 'def7db-WATO', group: 'real', photo: photo('def7db'), fields: MACHINE_FIELDS, regions: WATO35_REGIONS,
    quad: qn([0.125, 0.155, 0.788, 0.148, 0.792, 0.772, 0.122, 0.778]),
    truth: { ventMode: 'PCV', pPeak: 10, pPlat: 10, peep: 3, vtExp: 37, mv: 0.5, rrMeas: 12, fio2: 72, vtInsp: 45, raw: 60, compliance: 6, setPinsp: 10, setRr: 12, setIE: '1:2', setTslope: 0.1, setPeep: 3 } },
  { name: '9978ad-WATO', group: 'real', photo: photo('9978ad'), fields: MACHINE_FIELDS, regions: WATO35_REGIONS,
    quad: qn([0.025, 0.025, 0.842, 0.018, 0.848, 0.888, 0.018, 0.892]),
    truth: { ventMode: 'PCV', pPeak: 11, pPlat: 10, peep: 4, vtExp: 39, mv: 0.5, rrMeas: 12, fio2: 72, vtInsp: 41, raw: 53, compliance: 7, setPinsp: 10, setRr: 12, setIE: '1:2', setTslope: 0.1, setPeep: 3 } },
  { name: '9aafcc-WATO', group: 'real', photo: photo('9aafcc'), fields: MACHINE_FIELDS, regions: WATO35_REGIONS,
    quad: qn([0.415, 0.095, 0.845, 0.095, 0.848, 0.358, 0.413, 0.360]),
    truth: { ventMode: 'Manual', pPeak: 3, pPlat: 2, peep: 3, vtExp: 39, fio2: 87, raw: null, compliance: null },
    exclude: ['rrMeas', 'mv', 'vtInsp'] },
  { name: '7e19df-uMEC', group: 'real', photo: photo('7e19df'), fields: MONITOR_FIELDS, regions: UMEC12_REGIONS,
    quad: qn([0.108, 0.162, 0.555, 0.158, 0.562, 0.400, 0.100, 0.405]),
    truth: { hr: 132, pr: 132, etco2: 38, rr: 12, fico2: 0, t2: 38.7, t1: null, nibpSys: null, nibpDia: null, nibpMap: null },
    exclude: ['spo2'] },
  { name: '7e19df-WATO', group: 'real', photo: photo('7e19df'), fields: MACHINE_FIELDS, regions: WATO35_REGIONS,
    quad: qn([0.340, 0.550, 0.800, 0.544, 0.808, 0.775, 0.337, 0.778]),
    truth: { ventMode: 'PCV', pPeak: 9, pPlat: 9, peep: 3, vtExp: 47, mv: 0.7, rrMeas: 12, fio2: 69, vtInsp: 55, raw: 43, compliance: 10, setPinsp: 8, setRr: 12, setIE: '1:2', setTslope: 0.1, setPeep: null } },
  { name: '8d1f51-uMEC', group: 'real', photo: photo('8d1f51'), fields: MONITOR_FIELDS, regions: UMEC12_REGIONS,
    quad: qn([0.050, 0.015, 1.000, 0.018, 1.000, 0.720, 0.045, 0.723]),
    truth: { t2: 37.5, hr: null, spo2: null, pr: null, etco2: null, rr: null, fico2: null, t1: null, nibpSys: null, nibpDia: null, nibpMap: null } },
  { name: '476483-uMEC', group: 'real', photo: photo('476483'), fields: MONITOR_FIELDS, regions: UMEC12_REGIONS,
    quad: qn([-0.08, 0.175, 0.995, 0.170, 0.998, 0.790, -0.08, 0.794]),
    truth: { hr: 126, spo2: 96, pr: 32, etco2: 30, rr: 12, fico2: 0, nibpSys: 125, nibpDia: 62, nibpMap: null, t2: 37.6, t1: null } },
  { name: 'b43530-uMEC', group: 'real', photo: photo('b43530'), fields: MONITOR_FIELDS, regions: UMEC12_REGIONS,
    quad: qn([-0.08, 0.170, 0.995, 0.165, 0.998, 0.790, -0.08, 0.794]),
    truth: { hr: 132, spo2: 96, pr: 32, etco2: 30, rr: 12, fico2: 0, nibpSys: 125, nibpDia: 62, nibpMap: null, t2: 37.6, t1: null } },
];

function loadJpeg(path: string): Pix {
  const raw = jpeg.decode(readFileSync(path), { useTArray: true, maxMemoryUsageInMB: 512 });
  let pix: Pix = { data: new Uint8ClampedArray(raw.data), width: raw.width, height: raw.height };
  const s = Math.min(1, 1600 / Math.max(pix.width, pix.height));
  if (s < 0.999) pix = resizeBilinear(pix, Math.round(pix.width * s), Math.round(pix.height * s));
  return pix;
}
const png = (pix: Pix) => { const p = new PNG({ width: pix.width, height: pix.height }); p.data.set(pix.data); return PNG.sync.write(p); };
function eq(got: unknown, truth: number | string | null): boolean {
  if (truth == null) return got == null || got === '';
  if (got == null || got === '') return false;
  if (typeof truth === 'number') return typeof got === 'number' && Math.abs(got - truth) < 0.051;
  return String(got).replace(/\s/g, '') === String(truth).replace(/\s/g, '');
}
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
function jitter(qd: Quad, amt: number): Quad {
  const j = (p: { x: number; y: number }) => ({ x: p.x + (rnd() * 2 - 1) * amt, y: p.y + (rnd() * 2 - 1) * amt });
  return { tl: j(qd.tl), tr: j(qd.tr), br: j(qd.br), bl: j(qd.bl) };
}

type Bucket = { exact: [number, number]; jit: [number, number]; exactNN: [number, number]; jitNN: [number, number]; errors: string[] };
function emptyBucket(): Bucket { return { exact: [0, 0], jit: [0, 0], exactNN: [0, 0], jitNN: [0, 0], errors: [] }; }
const pct = (a: number[]) => a[1] ? `${a[0]}/${a[1]} (${Math.round(a[0] * 100 / a[1])}%)` : '0/0';

async function main() {
  const wantTess = ENGINES.includes('tess');
  const wantPaddle = ENGINES.includes('paddle');
  let tessWorker: Awaited<ReturnType<typeof createWorker>> | null = null;
  if (wantTess) tessWorker = await createWorker('eng', OEM.LSTM_ONLY, { langPath: process.cwd() + '/public/ocr', gzip: true, cacheMethod: 'none' });
  if (wantPaddle) {
    const base = join(process.cwd(), 'public/ocr-paddle');
    await loadPaddleNode(join(base, 'PP-OCRv6_rec_small.onnx'), join(base, 'ppocrv6_dict.txt'));
  }

  const tessOcr = async (pix: Pix, kind: string, opts?: { psm?: 'line' | 'word' }) => {
    if (!tessWorker) throw new Error('нет Tesseract');
    const W = OCR as unknown as Record<string, unknown>;
    const wl = typeof W.whitelistFor === 'function' ? (W.whitelistFor as (k: string) => string)(kind) : OCR.OCR_DIGIT_WHITELIST;
    await tessWorker.setParameters({ tessedit_char_whitelist: wl, tessedit_pageseg_mode: String(opts?.psm === 'word' ? PSM.SINGLE_WORD : PSM.SINGLE_LINE) as never });
    const { data } = await tessWorker.recognize(png(pix));
    return { text: (data.text ?? '').trim(), confidence: data.confidence ?? 0 };
  };
  const paddleOcr = async (pix: Pix) => inferPaddleRec(pix);

  const stats: Record<string, Record<string, Bucket>> = {
    tess: { legacy: emptyBucket(), real: emptyBucket() },
    paddle: { legacy: emptyBucket(), real: emptyBucket() },
  };

  const t0 = Date.now();
  let images = 0;
  const cache = new Map<string, Pix>();
  const load = (path: string) => { let p = cache.get(path); if (!p) { p = loadJpeg(path); cache.set(path, p); } return p; };

  for (const engine of ENGINES) {
    if (engine !== 'tess' && engine !== 'paddle') continue;
    const colorCrops = engine === 'paddle';
    const ocr = engine === 'paddle' ? paddleOcr : tessOcr;
    seed = 12345;
    for (const job of jobs) {
      const src = load(job.photo);
      const variants: Quad[] = [job.quad];
      if (job.jitter && JITTER > 0) for (let i = 0; i < JITTER; i++) variants.push(jitter(job.quad, 0.012));
      for (let vi = 0; vi < variants.length; vi++) {
        const qp = normalizedQuadToPixels(variants[vi], src.width, src.height);
        const sz = outputSizeForQuad(qp);
        const screen = warpPerspective(src, qp, sz.width, sz.height);
        if (vi === 0 && process.env.BENCH_SAVE) writeFileSync(`/tmp/bench-${engine}-${job.name}.png`, png(screen));
        images++;
        const res = await OCR.recognizeFields({ screen, fields: job.fields, regions: job.regions, ocr: ocr as never, colorCrops });
        const line: string[] = [];
        const bucket = stats[engine][job.group];
        for (const [k, t] of Object.entries(job.truth)) {
          const got = res.values[k] ?? null;
          const ok = eq(got, t);
          const skipped = job.exclude?.includes(k);
          if (!skipped) {
            const b = vi === 0 ? bucket.exact : bucket.jit; b[1]++; if (ok) b[0]++;
            if (t != null) { const c = vi === 0 ? bucket.exactNN : bucket.jitNN; c[1]++; if (ok) c[0]++; }
            if (!ok && vi === 0) bucket.errors.push(`${job.name} ${k}: ${JSON.stringify(got)} (эталон ${JSON.stringify(t)}) raw="${res.details.find(d => d.key === k)?.raw ?? ''}" flag=${res.flags[k] ?? ''}`);
          }
          if (vi === 0 || !ok) line.push(`${skipped ? '··' : ok ? 'ok' : 'XX'} ${k}=${JSON.stringify(got)}${ok || skipped ? '' : `(${JSON.stringify(t)}) raw="${res.details.find(d => d.key === k)?.raw ?? ''}"`}`);
        }
        if (vi === 0) console.log(`${engine} ${job.name}: ${line.join(' | ')}`);
        else if (line.some(s => s.startsWith('XX'))) console.log(`${engine} ${job.name}#${vi}: ${line.filter(s => s.startsWith('XX')).join(' | ')}`);
      }
    }
  }

  const ms = Date.now() - t0;
  console.log(`\nВремя: ${((ms / 1000)).toFixed(1)} с, ${images} прогонов, ${(ms / Math.max(1, images)).toFixed(0)} мс на прогон`);
  for (const engine of ENGINES) {
    if (!stats[engine]) continue;
    console.log(`\n=== ${engine === 'paddle' ? 'PP-OCRv6' : 'Tesseract'} ===`);
    for (const group of ['legacy', 'real'] as const) {
      const b = stats[engine][group];
      const label = group === 'legacy' ? 'Старые 2 фото' : 'Новые 9 фото';
      console.log(`${label}, точный кадр: все поля ${pct(b.exact)}, поля со значением ${pct(b.exactNN)}`);
      if (b.jit[1]) console.log(`${label}, дрожание ±1.2% ×${JITTER}: все поля ${pct(b.jit)}, поля со значением ${pct(b.jitNN)}`);
      if (b.errors.length) {
        console.log(`Ошибки (${label}):`);
        for (const e of b.errors) console.log('  ' + e);
      }
    }
  }
  if (tessWorker) await tessWorker.terminate();
}
main().catch(e => { console.error(e); process.exit(1); });
