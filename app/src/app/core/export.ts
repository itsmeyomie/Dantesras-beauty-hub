import { Capacitor } from '@capacitor/core';

/** A report table: heading, column names, rows. */
export interface ReportTable { heading: string; head: string[]; body: (string | number)[][]; }

/** Save a file: download in a browser; on the Android app, open the share sheet (save to Files, WhatsApp, email …). */
export async function saveFile(name: string, blob: Blob) {
  if (Capacitor.isNativePlatform()) {
    const [{ Filesystem, Directory }, { Share }] = await Promise.all([import('@capacitor/filesystem'), import('@capacitor/share')]);
    const data = await new Promise<string>((ok, bad) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(',')[1] ?? '');
      r.onerror = () => bad(r.error);
      r.readAsDataURL(blob);
    });
    const file = await Filesystem.writeFile({ path: name, data, directory: Directory.Cache });
    await Share.share({ title: name, url: file.uri, dialogTitle: 'Save or send the report' });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Excel opens this directly (CSV with a UTF-8 mark so "KSh" and names show correctly). */
export function excelCsv(title: string, tables: ReportTable[]): Blob {
  const cell = (v: string | number) => {
    const s = String(v ?? '');
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines: string[] = [cell(title), ''];
  for (const t of tables) {
    lines.push(cell(t.heading), t.head.map(cell).join(','), ...t.body.map((r) => r.map(cell).join(',')), '');
  }
  return new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
}

/** A printable PDF with one table per section (the PDF library loads only when needed). */
export async function pdfReport(title: string, subtitle: string, tables: ReportTable[]): Promise<Blob> {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  doc.setFontSize(16);
  doc.text(title, 40, 48);
  doc.setFontSize(10);
  doc.setTextColor(110);
  doc.text(subtitle, 40, 66);
  doc.setTextColor(0);
  let y = 86;
  for (const t of tables) {
    if (y > 740) { doc.addPage(); y = 48; }
    doc.setFontSize(12);
    doc.text(t.heading, 40, y);
    autoTable(doc, {
      startY: y + 8, head: [t.head], body: t.body.map((r) => r.map(String)), margin: { left: 40, right: 40 },
      styles: { fontSize: 9, cellPadding: 4 }, headStyles: { fillColor: [123, 30, 46] },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 26;
  }
  return doc.output('blob');
}

/**
 * Print a part of the screen. In a browser: the browser's print (save as PDF there).
 * In the Android app (where the browser print does nothing): the phone's printing screen, which can also save a PDF.
 */
export async function printScreen(el: HTMLElement | null, name: string) {
  if (!Capacitor.isNativePlatform() || !el) {
    window.print();
    return;
  }
  const copy = el.cloneNode(true) as HTMLElement;
  // charts are drawn on canvases: turn them into pictures so they print
  const src = el.querySelectorAll('canvas');
  copy.querySelectorAll('canvas').forEach((c, i) => {
    const img = document.createElement('img');
    try { img.src = (src[i] as HTMLCanvasElement).toDataURL('image/png'); } catch { /* leave empty */ }
    img.style.cssText = 'max-width:100%;height:auto';
    c.replaceWith(img);
  });
  copy.querySelectorAll('ion-button, ion-select, ion-input, ion-searchbar, button').forEach((b) => b.remove());
  let css = '';
  for (const sheet of Array.from(document.styleSheets)) {
    try { css += Array.from(sheet.cssRules).map((r) => r.cssText).join('\n'); } catch { /* other site */ }
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${name}</title><style>${css}
    body { background: #fff; padding: 12px; font-family: Arial, sans-serif; } .page-wrap { max-width: none; }</style></head>
    <body><h2 style="margin:0 0 8px">Dantesras Beauty Hub – ${name}</h2>${copy.outerHTML}</body></html>`;
  const { nativePrint } = await import('./receipt');
  await nativePrint(html, name);
}
