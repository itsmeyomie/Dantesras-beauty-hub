import { Capacitor, registerPlugin } from '@capacitor/core';
import { methodLabel } from './models';
import { BRAND, SCHOOL_SITE, SITE, brandImages } from './receipt-brand';

/** A sale's receipt as the database gives it (no commission, the client's number only for the owner). */
export interface Receipt {
  id: string; receipt_no: string; sold_at: string; status: 'completed' | 'void'; void_reason: string | null; channel: string;
  client: string; client_phone: string | null;
  subtotal: number; discount: number; transport_fee: number; total: number; paid: number; balance: number;
  items: { name: string; kind: 'service' | 'product'; qty: number; unit_price: number; line_total: number }[];
  payments: { kind: string; method: string; amount: number; mpesa_ref: string | null; paid_at: string }[];
  served_by: { name: string; part: 'main' | 'finisher' }[];
  entered_by: string | null;
}
export interface ReceiptRow { id: string; receipt_no: string; sold_at: string; client: string; total: number; balance: number; status: string; }

/** One school-fee payment's receipt: every course on the booking, as it stood at that payment. */
export interface SchoolReceipt {
  id: string; receipt_no: string; paid_at: string; kind: 'student' | 'booking'; booking_no: string | null;
  name: string; phone?: string | null; method: string; mpesa_ref: string | null; amount: number;
  courses: { course: string; course_fee: number; offer_name: string | null; offer_pct: number | null; discount: number; fee: number; paid: number; balance: number; this_payment: number | null }[];
  total_fee: number; total_paid: number; total_balance: number;
}
export interface SchoolReceiptRow { id: string; receipt_no: string; paid_at: string; amount: number; method: string; mpesa_ref: string | null; label: string; }

export const SALON = { name: 'Dantesras Beauty Hub', place: 'Ruiru, Kenya', thanks: 'Thank you for choosing Dantesras!' };

/** Native helper (Android): print through the phone's printing screen, send a file straight to WhatsApp. */
interface ReceiptNative {
  print(o: { html: string; name: string }): Promise<void>;
  shareWhatsApp(o: { path: string; text: string; phone?: string | null }): Promise<{ app: string }>;
}
const Native = registerPlugin<ReceiptNative>('Receipt');
/** Android printing screen for any small web page. */
export const nativePrint = (html: string, name: string) => Native.print({ html, name });

const money = (n: number) => 'KSh ' + Math.round(Number(n) || 0).toLocaleString('en-KE');
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const qtyName = (i: Receipt['items'][number]) => (Number(i.qty) !== 1 ? `${i.name} ×${Number(i.qty)}` : i.name);
const payName = (p: Receipt['payments'][number]) =>
  (p.kind === 'deposit' ? 'Deposit · ' : p.kind === 'debt' ? 'Paid later · ' : '') + methodLabel(p.method) + (p.mpesa_ref ? ` (…${p.mpesa_ref})` : '');
const servedText = (r: Receipt) => r.served_by.map((s) => `${s.name}${s.part === 'finisher' ? ' (finisher)' : ''}`).join(', ');
export const fileName = (r: { receipt_no: string }) => `Receipt-${r.receipt_no}.pdf`;
export const shareText = (r: Receipt) =>
  `${SALON.name} receipt ${r.receipt_no}\n${r.client} · ${when(r.sold_at)}\nTotal ${money(r.total)} · Paid ${money(r.paid)}${r.balance > 0 ? ` · Balance ${money(r.balance)}` : ''}\n${SALON.thanks}`;
export const schoolShareText = (r: SchoolReceipt) =>
  `${SALON.name} school fee receipt ${r.receipt_no}\n${r.name} · ${when(r.paid_at)}\nPaid ${money(r.amount)} · Balance remaining ${money(r.total_balance)}\n${SALON.thanks}`;
/** Course line "January offer: 12.5% off (KSh 7,500), fee now KSh 52,500", or nothing when there is no discount. */
export const offerLine = (c: SchoolReceipt['courses'][number]) =>
  c.discount > 0 ? `${c.offer_name ?? 'Discount'}${c.offer_pct ? `: ${Number(c.offer_pct)}% off` : ''} (${money(c.discount)}), fee now ${money(c.fee)}` : '';

// ---------------------------------------------------------------------------------------------
// One layout, drawn two ways (PDF and print page), so every receipt has the same Dantesras look.
// ---------------------------------------------------------------------------------------------
type Block =
  | { t: 'title'; text: string; sub: string }
  | { t: 'void'; text: string }
  | { t: 'rule' }
  | { t: 'row'; l: string; r: string; bold?: boolean }
  | { t: 'lab'; text: string }
  | { t: 'course'; name: string; paid: string; notes: string[]; bal: string }
  | { t: 'total'; l: string; r: string }
  | { t: 'bar'; l: string; r: string };
interface Layout { name: string; place: string; blocks: Block[]; qrUrl: string; qrTitle: string; qrText: string; footer: string[]; }

export function saleLayout(r: Receipt): Layout {
  const b: Block[] = [
    { t: 'title', text: 'RECEIPT', sub: `No. ${r.receipt_no} · ${when(r.sold_at)}` },
    ...(r.status === 'void' ? [{ t: 'void', text: `VOID – ${r.void_reason ?? ''}` } as Block] : []),
    { t: 'rule' }, { t: 'row', l: 'Client', r: r.client, bold: true },
    ...(r.served_by.length ? [{ t: 'row', l: 'Served by', r: servedText(r) } as Block] : []),
    { t: 'rule' }, { t: 'lab', text: 'Services' },
    ...r.items.map((i) => ({ t: 'row', l: qtyName(i), r: money(i.line_total) }) as Block),
    { t: 'rule' }, { t: 'row', l: 'Subtotal', r: money(r.subtotal) },
    ...(r.discount > 0 ? [{ t: 'row', l: 'Discount', r: '− ' + money(r.discount) } as Block] : []),
    ...(r.transport_fee > 0 ? [{ t: 'row', l: 'Transport (home service)', r: money(r.transport_fee) } as Block] : []),
    { t: 'total', l: 'TOTAL', r: money(r.total) },
    ...r.payments.map((p) => ({ t: 'row', l: payName(p), r: money(p.amount) }) as Block),
    { t: 'row', l: 'Paid', r: money(r.paid), bold: true },
    ...(r.balance > 0 ? [{ t: 'bar', l: 'BALANCE TO PAY', r: money(r.balance) } as Block] : []),
  ];
  return { name: SALON.name, place: SALON.place, blocks: b, qrUrl: SITE, qrTitle: 'Scan to book your next visit', qrText: 'Dantesras Beauty Hub app', footer: [SALON.thanks] };
}

export function schoolLayout(r: SchoolReceipt): Layout {
  const b: Block[] = [
    { t: 'title', text: 'FEE RECEIPT', sub: `No. ${r.receipt_no} · ${when(r.paid_at)}` },
    { t: 'rule' }, { t: 'row', l: 'Student', r: r.name, bold: true },
    ...(r.booking_no ? [{ t: 'row', l: 'Booking', r: r.booking_no } as Block] : []),
    { t: 'rule' }, { t: 'lab', text: r.courses.length > 1 ? 'Courses' : 'Course' },
    ...r.courses.map((c) => ({
      t: 'course', name: c.course,
      paid: `${money(c.paid)} paid`,
      notes: [`Course fee ${money(c.course_fee)}`, offerLine(c)].filter(Boolean),
      bal: money(c.balance),
    }) as Block),
    { t: 'rule' },
    { t: 'row', l: `Paid today (${methodLabel(r.method)}${r.mpesa_ref ? ' …' + r.mpesa_ref : ''})`, r: money(r.amount), bold: true },
    { t: 'row', l: `Paid so far${r.courses.length > 1 ? ' (all courses)' : ''}`, r: money(r.total_paid) },
    { t: 'bar', l: 'BALANCE REMAINING', r: money(r.total_balance) },
  ];
  return {
    name: SALON.name, place: SALON.place, blocks: b, qrUrl: SCHOOL_SITE, qrTitle: 'Scan to open Dantesras',
    qrText: 'Hair and Beauty School: see your courses, balance and timetable.',
    footer: ['Booking fee is non-refundable · Keep this receipt', SALON.thanks],
  };
}

/** 80 mm wide PDF: fits receipt-roll printers and prints fine on A4. */
async function layoutPdf(lay0: Layout): Promise<Blob> {
  // the PDF's built-in font has no minus sign or arrow
  const clean = (t: string) => t.replace(/[−–]/g, '-').replace(/→/g, '>');
  const lay: Layout = JSON.parse(clean(JSON.stringify(lay0)));
  const { jsPDF } = await import('jspdf');
  const { logo, qr } = await brandImages(lay.qrUrl);
  const W = 227; // 80 mm in points
  const L = 14, R = W - 14;
  const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  const draw = (doc: InstanceType<typeof jsPDF>) => {
    let y = 0;
    const fill = (hex: string) => doc.setFillColor(...rgb(hex));
    const text = (hex: string) => doc.setTextColor(...rgb(hex));
    const font = (size: number, bold = false) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); };
    // header
    fill(BRAND.maroon); doc.rect(0, 0, W, logo ? 134 : 56, 'F');
    y = 12;
    if (logo) {
      fill(BRAND.gold); doc.roundedRect(W / 2 - 47, y, 94, 94, 7, 7, 'F');
      doc.addImage(logo, 'PNG', W / 2 - 45, y + 2, 90, 90);
      y += 94 + 14;
    } else y = 24;
    doc.setFont('times', 'bold'); doc.setFontSize(13); text(BRAND.goldLight); doc.text(lay.name, W / 2, y, { align: 'center' });
    y += 11; font(7.5); doc.text(lay.place.toUpperCase(), W / 2, y, { align: 'center' });
    y += 8; fill(BRAND.gold); doc.rect(0, y, W, 3, 'F'); y += 16;
    const rule = () => { doc.setDrawColor(...rgb('#c9a96a')); doc.setLineDashPattern([2, 2], 0); doc.line(L, y - 5, R, y - 5); doc.setLineDashPattern([], 0); y += 7; };
    const row = (l: string, r: string, bold = false, size = 8.5, color = BRAND.ink) => {
      font(size, bold); text(color);
      const wrapped = doc.splitTextToSize(l, R - L - 70) as string[];
      doc.text(wrapped, L, y);
      doc.text(r, R, y, { align: 'right' });
      y += wrapped.length * (size + 3) + 2;
    };
    for (const b of lay.blocks) {
      if (b.t === 'title') {
        font(10, true); text(BRAND.maroon); doc.text(b.text.split('').join(' '), W / 2, y, { align: 'center' }); y += 12;
        font(7.5); text(BRAND.mute); doc.text(b.sub, W / 2, y, { align: 'center' }); y += 6;
      } else if (b.t === 'void') { font(9, true); text('#b3261e'); doc.text(b.text, W / 2, y + 4, { align: 'center' }); y += 14; }
      else if (b.t === 'rule') { y += 2; rule(); }
      else if (b.t === 'lab') { font(7, true); text(BRAND.goldDark); doc.text(b.text.toUpperCase(), L, y); y += 11; }
      else if (b.t === 'row') row(b.l, b.r, b.bold);
      else if (b.t === 'course') {
        const noteLines = b.notes.flatMap((n) => doc.splitTextToSize(n, R - L - 18) as string[]);
        const h = 12 + noteLines.length * 10 + 13 + 6;
        fill(BRAND.cream); doc.rect(L, y - 8, R - L, h, 'F'); fill(BRAND.maroon); doc.rect(L, y - 8, 2.5, h, 'F');
        font(9, true); text(BRAND.maroon); doc.text(b.name, L + 9, y + 2);
        text(BRAND.ink); doc.text(b.paid, R - 5, y + 2, { align: 'right' }); y += 13;
        font(7.5); text(BRAND.mute); for (const n of noteLines) { doc.text(n, L + 9, y); y += 10; }
        font(8, true); text(BRAND.ink); doc.text('Balance on this course', L + 9, y + 2); doc.text(b.bal, R - 5, y + 2, { align: 'right' });
        y += 24;
      } else if (b.t === 'total') {
        fill(BRAND.cream); doc.roundedRect(L, y - 10, R - L, 20, 3, 3, 'F');
        font(10.5, true); text(BRAND.maroon); doc.text(b.l, L + 7, y + 3); doc.text(b.r, R - 7, y + 3, { align: 'right' }); y += 22;
      } else if (b.t === 'bar') {
        y += 2; fill(BRAND.maroon); doc.setDrawColor(...rgb(BRAND.gold)); doc.setLineWidth(0.8);
        doc.roundedRect(L, y - 10, R - L, 22, 3, 3, 'FD');
        font(9.5, false); text(BRAND.goldLight); doc.text(b.l, L + 7, y + 4);
        font(10.5, true); doc.text(b.r, R - 7, y + 4, { align: 'right' }); y += 28;
      }
    }
    rule();
    if (qr) {
      doc.addImage(qr, 'PNG', L, y - 2, 62, 62);
      font(8, true); text(BRAND.ink); doc.text(lay.qrTitle, L + 72, y + 14);
      font(7.5); text(BRAND.mute); doc.text(doc.splitTextToSize(lay.qrText, R - L - 72) as string[], L + 72, y + 26);
      y += 70;
    }
    font(7.5); text(BRAND.mute);
    lay.footer.forEach((f, i) => { if (i === lay.footer.length - 1) { font(8.5, true); text(BRAND.maroon); } doc.text(f, W / 2, y, { align: 'center' }); y += 11; });
    return y + 8;
  };
  // measure first, then draw on a page exactly as tall as the receipt
  const probe = new jsPDF({ unit: 'pt', format: [W, 3000] });
  const H = Math.max(300, Math.ceil(draw(probe)));
  const doc = new jsPDF({ unit: 'pt', format: [W, H] });
  draw(doc);
  return doc.output('blob');
}

/** The same receipt as a small web page (for printing). */
async function layoutHtml(lay: Layout, title: string): Promise<string> {
  const { logo, qr } = await brandImages(lay.qrUrl);
  const e = (t: unknown) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const body = lay.blocks.map((b) => {
    switch (b.t) {
      case 'title': return `<div class="c ttl">${e(b.text.split('').join(' '))}</div><div class="c s">${e(b.sub)}</div>`;
      case 'void': return `<div class="c void">${e(b.text)}</div>`;
      case 'rule': return '<hr>';
      case 'lab': return `<div class="lab">${e(b.text)}</div>`;
      case 'row': return `<div class="ln${b.bold ? ' b' : ''}"><span>${e(b.l)}</span><span>${e(b.r)}</span></div>`;
      case 'course': return `<div class="course"><div class="ln"><span class="n">${e(b.name)}</span><span class="b">${e(b.paid)}</span></div>${b.notes.map((n) => `<div class="s">${e(n)}</div>`).join('')}<div class="ln"><span class="s">Balance on this course</span><span class="b">${e(b.bal)}</span></div></div>`;
      case 'total': return `<div class="tot ln b"><span>${e(b.l)}</span><span>${e(b.r)}</span></div>`;
      case 'bar': return `<div class="bal ln"><span>${e(b.l)}</span><span class="b">${e(b.r)}</span></div>`;
    }
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${e(title)}</title><style>
  @page { size: 80mm auto; margin: 3mm; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font: 12px/1.35 Arial, sans-serif; color: ${BRAND.ink}; margin: 0 auto; max-width: 74mm; }
  .top { background: ${BRAND.maroon}; text-align: center; padding: 8px 0; color: ${BRAND.goldLight}; }
  .top img { width: 30mm; height: 30mm; border-radius: 6px; border: 1.5px solid ${BRAND.gold}; display: block; margin: 0 auto 4px; }
  .top b { font: bold 14px Georgia, serif; display: block; } .top span { font-size: 9px; letter-spacing: 2px; text-transform: uppercase; }
  .gold { height: 3px; background: ${BRAND.gold}; margin-bottom: 8px; }
  .c { text-align: center; } .s { font-size: 10.5px; color: ${BRAND.mute}; } .ttl { color: ${BRAND.maroon}; font-weight: bold; letter-spacing: 1px; }
  .void { color: #b3261e; font-weight: bold; } hr { border: 0; border-top: 1px dashed #c9a96a; margin: 6px 0; }
  .ln { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; } .ln span:last-child { text-align: right; white-space: nowrap; }
  .b { font-weight: bold; } .lab { font-size: 9px; letter-spacing: 1.5px; text-transform: uppercase; color: ${BRAND.goldDark}; }
  .course { background: ${BRAND.cream}; border-left: 3px solid ${BRAND.maroon}; padding: 5px 7px; margin: 5px 0; } .course .n { font-weight: bold; color: ${BRAND.maroon}; }
  .tot { background: ${BRAND.cream}; color: ${BRAND.maroon}; padding: 4px 7px; margin-top: 4px; font-size: 13px; }
  .bal { background: ${BRAND.maroon}; color: ${BRAND.goldLight}; border: 1px solid ${BRAND.gold}; padding: 6px 7px; margin-top: 6px; font-size: 13px; }
  .qr { display: flex; gap: 8px; align-items: center; } .qr img { width: 24mm; height: 24mm; } .qr div { font-size: 10px; color: #5a4a4c; }
  .ft { text-align: center; font-size: 10px; color: ${BRAND.mute}; margin-top: 6px; } .ft b { color: ${BRAND.maroon}; font-size: 11px; }
  </style></head><body>
  <div class="top">${logo ? `<img src="${logo}" alt="">` : ''}<b>${e(lay.name)}</b><span>${e(lay.place)}</span></div><div class="gold"></div>
  ${body}<hr>
  ${qr ? `<div class="qr"><img src="${qr}" alt="QR code"><div><b>${e(lay.qrTitle)}</b><br>${e(lay.qrText)}</div></div>` : ''}
  <div class="ft">${lay.footer.map((f, i) => (i === lay.footer.length - 1 ? `<b>${e(f)}</b>` : e(f))).join('<br>')}</div></body></html>`;
}

export const receiptPdf = (r: Receipt) => layoutPdf(saleLayout(r));
export const receiptHtml = (r: Receipt) => layoutHtml(saleLayout(r), r.receipt_no);
export const schoolReceiptPdf = (r: SchoolReceipt) => layoutPdf(schoolLayout(r));
export const schoolReceiptHtml = (r: SchoolReceipt) => layoutHtml(schoolLayout(r), r.receipt_no);

async function blobBase64(blob: Blob): Promise<string> {
  return new Promise((ok, bad) => {
    const rd = new FileReader();
    rd.onload = () => ok(String(rd.result).split(',')[1] ?? '');
    rd.onerror = () => bad(rd.error);
    rd.readAsDataURL(blob);
  });
}
async function writeCache(name: string, blob: Blob) {
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  return Filesystem.writeFile({ path: name, data: await blobBase64(blob), directory: Directory.Cache });
}

/** What sharing needs from any receipt (a sale's or a school fee's). */
interface Doc { no: string; phone: string | null | undefined; text: string; pdf: () => Promise<Blob>; html: () => Promise<string>; }
const saleDoc = (r: Receipt): Doc => ({ no: r.receipt_no, phone: r.client_phone, text: shareText(r), pdf: () => receiptPdf(r), html: () => receiptHtml(r) });
const schoolDoc = (r: SchoolReceipt): Doc => ({ no: r.receipt_no, phone: r.phone, text: schoolShareText(r), pdf: () => schoolReceiptPdf(r), html: () => schoolReceiptHtml(r) });

/** PDF: download in a browser; on the phone, the share sheet (save to Files, Drive, email …). */
async function savePdfDoc(d: Doc) {
  const blob = await d.pdf();
  const name = fileName({ receipt_no: d.no });
  if (Capacitor.isNativePlatform()) {
    const f = await writeCache(name, blob);
    const { Share } = await import('@capacitor/share');
    await Share.share({ title: name, url: f.uri, dialogTitle: 'Save or send the receipt' });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** WhatsApp with the PDF attached. The owner's phone opens the client's chat; staff choose the chat. */
async function whatsAppDoc(d: Doc): Promise<'app' | 'share' | 'web'> {
  const blob = await d.pdf();
  const name = fileName({ receipt_no: d.no });
  const phone = waNumber(d.phone);
  if (Capacitor.isNativePlatform()) {
    const f = await writeCache(name, blob);
    await Native.shareWhatsApp({ path: f.uri, text: d.text, phone });
    return 'app';
  }
  const file = new File([blob], name, { type: 'application/pdf' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: name, text: d.text });
      return 'share';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'share';
    }
  }
  // computer: save the PDF and open WhatsApp with the message ready (attach the saved file there)
  await savePdfDoc(d);
  window.open(`https://wa.me/${phone ?? ''}?text=${encodeURIComponent(d.text)}`, '_blank');
  return 'web';
}

/** Print: the phone's printing screen (Wi-Fi printers, receipt printers with a print app) or the browser's. */
async function printDoc(d: Doc) {
  const html = await d.html();
  if (Capacitor.isNativePlatform()) {
    await Native.print({ html, name: d.no });
    return;
  }
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open(); doc.write(html); doc.close();
  setTimeout(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  }, 400);
}

export const savePdf = (r: Receipt) => savePdfDoc(saleDoc(r));
export const sendWhatsApp = (r: Receipt) => whatsAppDoc(saleDoc(r));
export const printReceipt = (r: Receipt) => printDoc(saleDoc(r));
export const saveSchoolPdf = (r: SchoolReceipt) => savePdfDoc(schoolDoc(r));
export const sendSchoolWhatsApp = (r: SchoolReceipt) => whatsAppDoc(schoolDoc(r));
export const printSchoolReceipt = (r: SchoolReceipt) => printDoc(schoolDoc(r));

/** 07xx / +2547xx → 2547xx (WhatsApp format) */
export function waNumber(p: string | null | undefined): string | null {
  const d = (p ?? '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('254')) return d;
  if (d.startsWith('0')) return '254' + d.slice(1);
  if (d.length === 9) return '254' + d;
  return d;
}
