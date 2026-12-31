// Связь с листом ОРИТ в наркозной карте: экран «Из ОРИТ» (подтверждение перед созданием карты), запросы из ОРИТ в списке карт, строка состояния связи в шапке карты.
import { useEffect, useState } from 'react';
import { userError } from './errorText';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getLocalSettings, type CaseRec } from '../db/db';
import { caseByLink, createCaseFromIcu } from '../db/icuCase';
import { desiredOf, hasTimes, icuBaseOf, importRows, needsIcuSend, parseIcuHash, planToImport, returnUrl, type IcuImport, type IcuPlan } from '../core/icuLink';
import { getSent } from '../sync/icuBridge';
import { icuBridgeError, loadIcuPlans, onSyncChange, syncConfigured } from '../sync/run';
import { go } from './App';

const hm = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const HIDDEN = 'anes.icuHidden';
const hidden = (): string[] => { try { return JSON.parse(localStorage.getItem(HIDDEN) || '[]'); } catch { return []; } };
const hide = (id: string) => { try { localStorage.setItem(HIDDEN, JSON.stringify([...new Set([...hidden(), id])].slice(-200))); } catch { /* ignore */ } };

function Rows({ imp }: { imp: IcuImport }) {
  return <div className="g" style={{ gap: 8, margin: '12px 0' }}>
    {importRows(imp).map(r => <div key={r.k} className="field" style={{ minHeight: 0 }}>
      <span className="fl">{r.k}</span><b style={{ fontSize: 20, opacity: r.empty ? 0.5 : 1 }}>{r.v}</b>
      {r.warn && <span className="lh w">{r.warn}</span>}
    </div>)}
  </div>;
}

/** Экран по ссылке из ОРИТ. Ничего не создаётся, пока врач не нажмёт «Создать карту». */
export function IcuImportScreen() {
  const imp = parseIcuHash(location.hash);
  const existing = useLiveQuery(async () => (imp ? (await caseByLink(imp.linkId)) ?? null : null), [imp?.linkId]);
  const [err, setErr] = useState('');
  if (!imp) return <div className="main"><section className="card"><div className="h">Из ОРИТ</div><p>Ссылка неполная или повреждена — карта не создана. Откройте её из листа ОРИТ ещё раз.</p>
    <div className="icu-actions"><button className="btn sec" onClick={() => go('/')}>К списку карт</button></div></section></div>;
  const create = async () => { try { const r = await createCaseFromIcu(imp); go(`/case/${r.id}/header`); } catch (e) { setErr('Не удалось создать карту: ' + userError(e) + '.'); } };
  return <div className="main"><section className="card">
    <div className="h">Из листа ОРИТ<span className="r">лист за {imp.dayDate.split('-').reverse().join('.')}</span></div>
    <div className="muted small">Это данные пациента из листа ОРИТ. Данных владельца здесь нет; чего нет в листе — в карте останется пустым.</div>
    <Rows imp={imp} />
    {existing === undefined ? null : existing
      ? <div className="ph" style={{ height: 'auto', alignItems: 'flex-start', textAlign: 'left' }}><b style={{ fontSize: 20 }}>Карта по этому запросу уже создана</b>
        <div className="icu-actions"><button className="btn pri" onClick={() => go(`/case/${existing.id}/${existing.stage === 'closed' ? 'recovery' : existing.stage}`)}>Открыть карту</button><button className="btn sec" onClick={() => go('/')}>К списку</button></div></div>
      : <div className="icu-actions"><button className="btn pri" onClick={create}>Создать карту</button><button className="btn sec" onClick={() => go('/')}>Не создавать</button></div>}
    {err && <div className="muted" style={{ color: 'var(--red)', marginTop: 8 }}>{err}</div>}
  </section></div>;
}

/** Запросы из ОРИТ в списке карт (нужна синхронизация). Тот же экран подтверждения: «Создать карту» показывает данные. */
export function IcuInbox() {
  const [plans, setPlans] = useState<IcuPlan[] | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'nosync' | 'error'>('idle');
  const [open, setOpen] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const cfg = useLiveQuery(async () => syncConfigured(await getLocalSettings()), []);
  useEffect(() => {
    if (cfg === undefined) return;
    if (!cfg) { setState('nosync'); return; }
    let alive = true; setState('loading');
    loadIcuPlans().then(p => { if (!alive) return; if (p === null) setState('nosync'); else { setPlans(p.filter(x => !hidden().includes(x.linkId))); setState('idle'); } }).catch(() => { if (alive) setState('error'); });
    return () => { alive = false; };
  }, [cfg, tick]);
  const online = navigator.onLine;
  if (cfg === false || state === 'nosync') return null;
  return <section className="card" style={{ marginBottom: 14 }}>
    <div className="h">Из ОРИТ<span className="r">{state === 'loading' ? 'проверяю…' : <button className="btn sm sec" onClick={() => setTick(t => t + 1)}>Проверить</button>}</span></div>
    {state === 'error' && <div className="muted small">Не удалось получить запросы из ОРИТ{online ? '' : ' — нет сети'}. Карту можно начать и из листа ОРИТ по кнопке «Анестезия».</div>}
    {state === 'idle' && plans && plans.length === 0 && <div className="muted small">Запросов за последние 36 часов нет. Врач ОРИТ нажимает «Анестезия» в листе пациента — запрос появится здесь.</div>}
    {plans?.map(p => {
      const imp = planToImport(p);
      return <div key={p.linkId} style={{ borderTop: '1px solid var(--line)', padding: '10px 0' }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <b style={{ fontSize: 20 }}>{p.name || 'Без клички'}</b>
          <span className="muted">{[p.speciesRaw, p.weightKg && `${p.weightKg.replace('.', ',')} кг`, p.age].filter(Boolean).join(' · ')}</span>
          <span className="muted small" style={{ marginLeft: 'auto' }}>запрос {hm(p.at)}{p.by ? ` · ${p.by}` : ''}</span>
        </div>
        {open === p.linkId
          ? <><Rows imp={imp} /><div className="icu-actions">
            <button className="btn pri" onClick={async () => { const r = await createCaseFromIcu(imp); go(`/case/${r.id}/header`); }}>Создать карту</button>
            <button className="btn sec" onClick={() => setOpen(null)}>Назад</button></div></>
          : <div className="icu-actions" style={{ paddingTop: 8 }}>
            <button className="btn sm pri" onClick={() => setOpen(p.linkId)}>Начать карту</button>
            <button className="btn sm sec" onClick={() => { hide(p.linkId); setPlans(x => x?.filter(y => y.linkId !== p.linkId) ?? null); }}>Скрыть</button></div>}
      </div>;
    })}
  </section>;
}

/** Маленькая приписка связи с ОРИТ в шапке пациента: «ОРИТ ✓». Нажатие открывает ОРИТ. Подробности — в подсказке. Без связи ничего не показывает. */
export function IcuLinkBadge({ c, part }: { c: CaseRec; part?: 'line' | 'manual' }) {
  const [, force] = useState(0);
  useEffect(() => onSyncChange(() => force(x => x + 1)), []);
  const cfg = useLiveQuery(async () => syncConfigured(await getLocalSettings()), []);
  if (!c.icuLink) return null;
  const d = desiredOf(c), pending = needsIcuSend(d, getSent(c.id)), err = icuBridgeError();
  const status = !hasTimes(c) ? 'время начала и конца уйдёт в лист ОРИТ, когда вы его отметите'
    : !pending ? `в листе ОРИТ: ${c.anesthesiaStartAt ? 'с ' + hm(c.anesthesiaStartAt) : ''}${c.anesthesiaEndAt ? ' до ' + hm(c.anesthesiaEndAt) : ' · идёт'} ✓`
    : cfg ? (err ? `не отправлено в ОРИТ: ${err}` : 'ждёт отправки в ОРИТ (уйдёт при ближайшей синхронизации)') : 'не отправлено: синхронизация выключена — нажмите «Передать в ОРИТ вручную»';
  const mark = !hasTimes(c) ? '' : !pending ? '✓' : '';
  const title = 'Связана с листом ОРИТ' + (c.icuLink.code ? ' · код ' + c.icuLink.code : '') + ' · лист за ' + c.icuLink.dayDate.split('-').reverse().join('.') + ' · ' + status;
  if (part === 'manual') return hasTimes(c) && pending && !cfg ? <a className="icu-mini-send" href={returnUrl(icuBaseOf(document.baseURI), c, c.icuLink)}>Передать в ОРИТ вручную</a> : null;
  if (part === 'line') return <a className={'icu-mini' + (mark ? '' : ' wait')} href={icuBaseOf(document.baseURI)} title={title} aria-label={title}>ОРИТ {mark ? <b>✓</b> : pending && hasTimes(c) ? '· ждёт' : null}</a>;
  return <span className="icu-mini-row">
    <a className={'icu-mini' + (mark ? '' : ' wait')} href={icuBaseOf(document.baseURI)} title={title} aria-label={title}>ОРИТ {mark ? <b>✓</b> : pending && hasTimes(c) ? '· ждёт' : null}</a>
    {hasTimes(c) && pending && !cfg && <a className="icu-mini-send" href={returnUrl(icuBaseOf(document.baseURI), c, c.icuLink)}>Передать в ОРИТ вручную</a>}
  </span>;
}
