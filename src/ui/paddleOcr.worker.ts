// Воркер PP-OCRv6 rec-only. Без OffscreenCanvas: предобработка на TypedArray, onnxruntime-web WASM, 1 поток.
import * as ort from 'onnxruntime-web/wasm';
import { decodeCtcAuto, parseDictText, preprocessRec } from '../core/paddleRec';

function postToMain(data: unknown): void { (self as unknown as { postMessage: (d: unknown) => void }).postMessage(data); }

let session: ort.InferenceSession | null = null;
let charset: string[] | null = null;

async function init(opts: { wasmPaths: string; modelUrl: string; dictUrl: string }): Promise<void> {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  ort.env.wasm.wasmPaths = opts.wasmPaths;
  session = await ort.InferenceSession.create(opts.modelUrl, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  charset = parseDictText(await (await fetch(opts.dictUrl)).text());
}

async function infer(data: Uint8ClampedArray, width: number, height: number): Promise<{ text: string; confidence: number }> {
  if (!session || !charset) throw new Error('Paddle rec не загружен');
  const t = preprocessRec({ data, width, height });
  const input = new ort.Tensor('float32', t.data, [1, 3, t.height, t.width]);
  const out = await session.run({ x: input });
  const name = session.outputNames[0] ?? Object.keys(out)[0];
  const tensor = out[name];
  if (!tensor) throw new Error('Paddle rec: нет выхода');
  const dims = tensor.dims;
  let time: number, classes: number;
  if (dims.length === 3) { time = dims[1]; classes = dims[2]; }
  else if (dims.length === 2) { time = dims[0]; classes = dims[1]; }
  else throw new Error(`Paddle rec: неожиданная форма выхода ${dims.join('×')}`);
  return decodeCtcAuto(tensor.data as Float32Array, time, classes, charset);
}

self.onmessage = (e: MessageEvent) => {
  const msg = e.data as { id: number; type: string; wasmPaths?: string; modelUrl?: string; dictUrl?: string; buffer?: ArrayBuffer; width?: number; height?: number };
  const { id, type } = msg;
  (async () => {
    if (type === 'init') {
      await init({ wasmPaths: msg.wasmPaths!, modelUrl: msg.modelUrl!, dictUrl: msg.dictUrl! });
      postToMain({ id, ok: true });
      return;
    }
    if (type === 'infer') {
      const r = await infer(new Uint8ClampedArray(msg.buffer!), msg.width!, msg.height!);
      postToMain({ id, ok: true, text: r.text, confidence: r.confidence });
      return;
    }
    throw new Error(`неизвестная команда ${type}`);
  })().catch(err => {
    postToMain({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  });
};
