import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { icuSheetPdfLabel } from '../core/icuLink';
import { newCase } from '../db/db';
import { ChartDoc } from './PrintView';

const link = { linkId: 'L1', patientId: 'p1', dayId: 'd1', dayDate: '2026-12-08', code: 'К-17' };
const doc = (c: ReturnType<typeof newCase>) => renderToStaticMarkup(createElement(ChartDoc, { c, admins: [], ticks: [], clinicName: 'Клиника', scale: [] }));

describe('PDF наркозной карты: код листа ОРИТ', () => {
  it('подпись только для связанной карты', () => {
    expect(icuSheetPdfLabel(undefined)).toBe('');
    expect(icuSheetPdfLabel(null)).toBe('');
    expect(icuSheetPdfLabel(link)).toBe('Лист ОРИТ: код К-17 от 08.12.2026');
    expect(icuSheetPdfLabel({ ...link, code: undefined })).toBe('Лист ОРИТ от 08.12.2026');
  });
  it('в шапке блока «Пациент» есть код листа ОРИТ, если карта связана', () => {
    const c = { ...newCase(), patientName: 'Мурка', icuLink: link };
    const html = doc(c);
    expect(html).toContain('<span>Пациент</span><span class="picu">Лист ОРИТ: код К-17 от 08.12.2026</span>');
  });
  it('без связи с ОРИТ в PDF ничего про лист ОРИТ нет', () => {
    const html = doc({ ...newCase(), patientName: 'Мурка' });
    expect(html).not.toContain('Лист ОРИТ');
    expect(html).not.toContain('picu');
  });
});
