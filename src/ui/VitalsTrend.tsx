// График показателей прямо в приложении (поддержание, пробуждение): ЧСС, SpO₂, EtCO₂, АД (сист/диаст/среднее) и T по времени.
// Ряды и шкала — та же логика, что у графика в PDF (core/report: buildSeries, niceRange). Без порогов и целевых диапазонов.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { buildSeries, niceRange, type Series, type SeriesKey, type TickLike } from '../core/report';
import { fmt, fmtTime } from '../core/logic';
import type { Infusion } from '../db/db';
import { BolusBands } from './BolusUi';
import { bolusEnd, bolusLabel, bolusStart, bolusesAt, liveBoluses } from '../core/fluids';

// Без красного: серии различаются цветом и штрихом.
export const TREND_STYLE: Record<SeriesKey, { c: string; dash?: string }> = {
  hr: { c: 'var(--txt)' }, spo2: { c: 'var(--brand)' }, etco2: { c: 'var(--trend-etco2)', dash: '7 4' },
  sys: { c: 'var(--cyan)', dash: '2 3' }, dia: { c: 'var(--cyan)', dash: '8 4' }, map: { c: 'var(--trend-map)' }, temp: { c: 'var(--trend-temp)' },
};

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(360);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(240, Math.round(el.clientWidth))));
    ro.observe(el); setW(Math.max(240, Math.round(el.clientWidth)));
    return () => ro.disconnect();
  }, []);
  return { ref, w };
}

function pickStep(ms: number) {
  const min = ms / 60_000;
  for (const s of [5, 10, 15, 30, 60, 120]) if (min / s <= 6) return s * 60_000;
  return 240 * 60_000;
}

function Plot({ series, t0, t1, range, h, W, showTime }: { series: Series[]; t0: number; t1: number; range: [number, number]; h: number; W: number; showTime: boolean }) {
  const L = 40, R = 10, T = 10, B = showTime ? 24 : 8;
  const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const y = (val: number) => T + (1 - (val - range[0]) / (range[1] - range[0])) * (h - T - B);
  const ticksY = Array.from({ length: 5 }, (_, i) => range[0] + (i * (range[1] - range[0])) / 4);
  const stepMs = pickStep(t1 - t0);
  const ticksX: number[] = []; for (let t = Math.ceil(t0 / stepMs) * stepMs; t <= t1; t += stepMs) ticksX.push(t);
  const dec = range[1] - range[0] < 5 ? 1 : 0;
  return <svg className="trend-dark" viewBox={'0 0 ' + W + ' ' + h} width={W} height={h} role="img" aria-label="График показателей">
    {ticksY.map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--line2)" strokeWidth={1} />
      <text x={L - 6} y={y(v) + 4} fontSize={12} fill="var(--mut)" textAnchor="end">{fmt(v, dec)}</text></g>)}
    {ticksX.map(t => <g key={t}><line x1={x(t)} x2={x(t)} y1={T} y2={h - B} stroke="var(--line)" strokeWidth={1} />
      {showTime && <text x={x(t)} y={h - 7} fontSize={12} fill="var(--mut)" textAnchor="middle">{fmtTime(new Date(t))}</text>}</g>)}
    {series.map(s => { const st = TREND_STYLE[s.key];
      return <g key={s.key}>
        {s.points.length > 1 && <polyline fill="none" stroke={st.c} strokeWidth={2.5} strokeDasharray={st.dash} strokeLinejoin="round" points={s.points.map(p => x(p.t).toFixed(1) + ',' + y(p.v).toFixed(1)).join(' ')} />}
        {s.points.map(p => <circle key={p.t} cx={x(p.t)} cy={y(p.v)} r={3.5} fill={st.c} />)}
      </g>; })}
  </svg>;
}

export function TrendChartDark({ ticks, boluses = [] }: { ticks: TickLike[]; boluses?: Infusion[] }) {
  const { ref, w } = useWidth<HTMLDivElement>();
  const series = buildSeries(ticks);
  const main = series.filter(s => s.key !== 'temp');
  const temp = series.find(s => s.key === 'temp');
  const bl = liveBoluses(boluses);
  const all = [...series.flatMap(s => s.points.map(p => p.t)), ...bl.flatMap(b => [bolusStart(b), bolusEnd(b)].filter(Boolean).map(x => new Date(x!).getTime()))];
  const t0 = all.length ? Math.min(...all) : 0, t1 = all.length ? Math.max(...all, t0 + 60_000) : 1;
  const bands = bl.length > 0 && <div style={{ paddingLeft: 40, paddingRight: 10 }}><BolusBands boluses={boluses} t0={t0} t1={t1} /></div>;
  const big = w >= 700;
  return <div ref={ref} style={{ width: '100%' }}>
    {series.length === 0 && bl.length === 0 && <div className="note">Пока нет записей показателей.</div>}
    {main.length > 0 && <Plot series={main} t0={t0} t1={t1} W={w} range={niceRange(main.flatMap(s => s.points.map(p => p.v)), 20, true)} h={big ? 300 : 210} showTime={!temp} />}
    {temp && <><div className="muted small" style={{ margin: '6px 0 0' }}>T, °C</div>
      <Plot series={[temp]} t0={t0} t1={t1} W={w} range={niceRange(temp.points.map(p => p.v), 0.5)} h={big ? 130 : 90} showTime /></>}
    {bands}
    {series.length > 0 && <div className="trend-legend">{series.map(s => <span key={s.key} style={{ color: TREND_STYLE[s.key].c }}>
      <i style={{ borderTopStyle: TREND_STYLE[s.key].dash ? 'dashed' : 'solid' }} />{s.label}</span>)}</div>}
  </div>;
}

const VIEW_KEY = 'anes.vitalsView';
type View = 'table' | 'chart';
const readView = (): View => { try { return localStorage.getItem(VIEW_KEY) === 'chart' ? 'chart' : 'table'; } catch { return 'table'; } };

/** Карточка «Показания» с переключателем «Таблица · График». */
export function VitalsCard({ ticks, count, right, children, empty, boluses = [], reminder }: { reminder?: ReactNode; ticks: TickLike[]; count: number; right?: ReactNode; children: ReactNode; empty?: ReactNode; boluses?: Infusion[] }) {
  const [view, setView] = useState<View>(readView);
  const pick = (v: View) => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* ignore */ } };
  return <section className={'card vitals-card' + (count > 0 && view === 'chart' ? ' vitals-chart' : '')}>
    <div className="h">Показания
      {reminder}
      <span className="r" style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>
        {count > 0 && <span className="vt-toggle" role="tablist">
          <button type="button" role="tab" aria-selected={view === 'table'} className={view === 'table' ? 'on' : ''} onClick={() => pick('table')}>Таблица</button>
          <button type="button" role="tab" aria-selected={view === 'chart'} className={view === 'chart' ? 'on' : ''} onClick={() => pick('chart')}>График</button>
        </span>}
        {right ?? <span>{count ? count + ' запис.' : 'пока пусто'}</span>}
      </span></div>
    {count === 0 ? empty : view === 'chart' ? <TrendChartDark ticks={ticks} boluses={boluses} /> : <>{children}{liveBoluses(boluses).length > 0 && <BolusTableStrip ticks={ticks} boluses={boluses} />}</>}
  </section>;
}

/** Таблица: полоса болюсов — у строк, записанных во время болюса, отметка слева от времени. */
function BolusTableStrip({ ticks, boluses }: { ticks: TickLike[]; boluses: Infusion[] }) {
  const rows = ticks.map(t => ({ at: (t as { at: string }).at, b: bolusesAt(boluses, (t as { at: string }).at) })).filter(r => r.b.length);
  return <div className="bolus-strip">
    <div className="muted small">Болюсы</div>
    {liveBoluses(boluses).map(b => <div key={b.id} className="bolus-strip-row"><i className="bolus-mark" />{bolusLabel(b)}</div>)}
    {rows.length > 0 && <div className="muted small">Во время болюса записаны: {rows.map(r => fmtTime(new Date(r.at))).join(', ')}</div>}
  </div>;
}
