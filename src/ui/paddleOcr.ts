// Клиент воркера PP-OCRv6: ленивая загрузка, SIMD-проверка, таймауты. Без SIMD — не стартуем (Safari 15 остаётся на Tesseract).
import type { OcrFn } from '../core/ocr';
import type { Pix } from '../core/geom';
import { wasmSimdSupported } from '../core/wasmSimd';
import { errorText, stepError, withTimeout } from './errorText';

export const PADDLE_TIMEOUT_MS = 45_000;

function paddleDir(): string {
  const base = import.meta.env.BASE_URL || '/';
  return new URL(`${base}ocr-paddle/`, window.location.href).href;
}

type Reply = { id: number; ok: boolean; text?: string; confidence?: number; error?: string };

let worker: Worker | null = null;
let loadPromise: Promise<Worker> | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: Reply) => void; reject: (e: Error) => void }>();

function handleMessage(ev: MessageEvent<Reply>): void {
  const msg = ev.data;
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  p.resolve(msg);
}

function handleError(ev: Event): void {
  const err = new Error('воркер PaddleOCR: ' + ((ev as ErrorEvent).message || 'ошибка'));
  for (const [, p] of pending) p.reject(err);
  pending.clear();
  worker?.terminate();
  worker = null;
  loadPromise = null;
}

function call(w: Worker, payload: Record<string, unknown>, timeoutMs = PADDLE_TIMEOUT_MS): Promise<Reply> {
  const id = nextId++;
  return withTimeout(new Promise<Reply>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, ...payload }, payload.buffer ? [payload.buffer as ArrayBuffer] : []);
  }), timeoutMs, 'превышено время ожидания (45 с)').catch(e => {
    pending.delete(id);
    throw e;
  });
}

export function paddleAvailable(): boolean {
  return wasmSimdSupported();
}

export async function getPaddleWorker(): Promise<Worker> {
  if (!wasmSimdSupported()) throw new Error('WASM SIMD недоступен');
  if (!loadPromise) {
    loadPromise = (async () => {
      const w = new Worker(new URL('./paddleOcr.worker.ts', import.meta.url), { type: 'module' });
      w.addEventListener('message', handleMessage);
      w.addEventListener('error', handleError);
      worker = w;
      const dir = paddleDir();
      const r = await call(w, {
        type: 'init',
        wasmPaths: dir,
        modelUrl: `${dir}PP-OCRv6_rec_small.onnx`,
        dictUrl: `${dir}ppocrv6_dict.txt`,
      }, 120_000);
      if (!r.ok) throw new Error(r.error || 'не удалось загрузить PaddleOCR');
      return w;
    })().catch(e => {
      loadPromise = null;
      worker = null;
      throw stepError('загрузка PaddleOCR', e);
    });
  }
  return loadPromise;
}

export const paddleOcr: OcrFn = async (pix: Pix) => {
  const w = await getPaddleWorker();
  const copy = pix.data.buffer.slice(pix.data.byteOffset, pix.data.byteOffset + pix.data.byteLength);
  const r = await call(w, { type: 'infer', buffer: copy, width: pix.width, height: pix.height });
  if (!r.ok) throw new Error(r.error || 'PaddleOCR не ответил');
  return { text: (r.text ?? '').trim(), confidence: r.confidence ?? 0 };
};

export function prefetchPaddleOcr(): void {
  if (!wasmSimdSupported()) return;
  void getPaddleWorker().catch(() => { loadPromise = null; });
}

export function paddleErrorText(e: unknown): string {
  return errorText(e);
}
