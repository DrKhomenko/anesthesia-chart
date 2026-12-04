// Загрузка PP-OCRv6 и распознавание кропа в Node (onnxruntime-node) — для бенча.
import { readFileSync } from 'node:fs';
import { decodeCtcAuto, parseDictText, preprocessRec, type RecPix } from './paddleRec';

type Ort = typeof import('onnxruntime-node');
let ortMod: Ort | null = null;
let session: import('onnxruntime-node').InferenceSession | null = null;
let charset: string[] | null = null;

export async function loadPaddleNode(modelPath: string, dictPath: string): Promise<void> {
  if (!ortMod) ortMod = await import('onnxruntime-node');
  session = await ortMod.InferenceSession.create(modelPath);
  charset = parseDictText(readFileSync(dictPath, 'utf8'));
}

export function paddleNodeReady(): boolean {
  return !!(session && charset);
}

export async function inferPaddleRec(pix: RecPix): Promise<{ text: string; confidence: number }> {
  if (!session || !charset || !ortMod) throw new Error('Paddle rec не загружен');
  const t = preprocessRec(pix);
  const input = new ortMod.Tensor('float32', t.data, [1, 3, t.height, t.width]);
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
