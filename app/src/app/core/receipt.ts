import { Capacitor, registerPlugin } from '@capacitor/core';
import { methodLabel } from './models';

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
export const fileName = (r: Receipt) => `Receipt-${r.receipt_no}.pdf`;
export const shareText = (r: Receipt) =>
  `${SALON.name} receipt ${r.receipt_no}\n${r.client} · ${when(r.sold_at)}\nTotal ${money(r.total)} · Paid ${money(r.paid)}${r.balance > 0 ? ` · Balance ${money(r.balance)}` : ''}\n${SALON.thanks}`;

/** 80 mm wide PDF: fits receipt-roll printers and prints fine on A4. */
export async function receiptPdf(r: Receipt): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const W = 227; // 80 mm in points
  const L = 14, R = W - 14;
  const lines = 22 + r.items.length * 2 + r.payments.length + (r.discount > 0 ? 1 : 0) + (r.transport_fee > 0 ? 1 : 0) + (r.served_by.length ? 2 : 0);
  const doc = new jsPDF({ unit: 'pt', format: [W, Math.max(300, 60 + lines * 13)] });
  let y = 26;
  const center = (t: string, size: number, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); doc.text(t, W / 2, y, { align: 'center' }); y += size + 4;
  };
  const row = (left: string, right: string, bold = false, size = 8.5) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size);
    const wrapped = doc.splitTextToSize(left, R - L - 70) as string[];
    doc.text(wrapped, L, y);
    doc.text(right, R, y, { align: 'right' });
    y += wrapped.length * (size + 3) + 2;
  };
  const rule = () => { doc.setDrawColor(150); doc.setLineDashPattern([2, 2], 0); doc.line(L, y - 4, R, y - 4); y += 6; };
  center(SALON.name, 13, true);
  center(SALON.place, 8);
  y += 2;
  center(`Receipt ${r.receipt_no}`, 10, true);
  center(when(r.sold_at), 8);
  if (r.status === 'void') center(`VOID – ${r.void_reason ?? ''}`, 9, true);
  rule();
  row('Client', r.client);
  if (r.served_by.length) row('Served by: ' + servedText(r), '');
  rule();
  for (const i of r.items) row(qtyName(i), money(i.line_total));
  rule();
  row('Subtotal', money(r.subtotal));
  if (r.discount > 0) row('Discount', '− ' + money(r.discount));
  if (r.transport_fee > 0) row('Transport (home service)', money(r.transport_fee));
  row('TOTAL', money(r.total), true, 10.5);
  rule();
  for (const p of r.payments) row(payName(p), money(p.amount));
  row('Paid', money(r.paid), true);
  if (r.balance > 0) row('Balance to pay', money(r.balance), true);
  rule();
  center(SALON.thanks, 8.5);
  return doc.output('blob');
}

/** The same receipt as a small web page (for printing). */
export function receiptHtml(r: Receipt): string {
  const e = (t: unknown) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const tr = (l: string, rr: string, b = false) => `<tr${b ? ' class="b"' : ''}><td>${e(l)}</td><td class="r">${e(rr)}</td></tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${e(r.receipt_no)}</title><style>
  @page { size: 80mm auto; margin: 4mm; }
  body { font: 12px/1.35 Arial, sans-serif; color: #000; margin: 0 auto; max-width: 72mm; }
  h1 { font-size: 16px; text-align: center; margin: 4px 0 0; } .c { text-align: center; } .s { font-size: 11px; }
  table { width: 100%; border-collapse: collapse; } td { padding: 2px 0; vertical-align: top; } .r { text-align: right; white-space: nowrap; padding-left: 8px; }
  .b td { font-weight: bold; } hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
  </style></head><body>
  <h1>${e(SALON.name)}</h1><div class="c s">${e(SALON.place)}</div>
  <div class="c" style="margin-top:6px"><b>Receipt ${e(r.receipt_no)}</b></div><div class="c s">${e(when(r.sold_at))}</div>
  ${r.status === 'void' ? `<div class="c"><b>VOID – ${e(r.void_reason)}</b></div>` : ''}<hr>
  <table>${tr('Client', r.client)}${r.served_by.length ? tr('Served by', servedText(r)) : ''}</table><hr>
  <table>${r.items.map((i) => tr(qtyName(i), money(i.line_total))).join('')}</table><hr>
  <table>${tr('Subtotal', money(r.subtotal))}${r.discount > 0 ? tr('Discount', '− ' + money(r.discount)) : ''}
  ${r.transport_fee > 0 ? tr('Transport (home service)', money(r.transport_fee)) : ''}${tr('TOTAL', money(r.total), true)}</table><hr>
  <table>${r.payments.map((p) => tr(payName(p), money(p.amount))).join('')}${tr('Paid', money(r.paid), true)}
  ${r.balance > 0 ? tr('Balance to pay', money(r.balance), true) : ''}</table><hr>
  <div class="c s">${e(SALON.thanks)}</div></body></html>`;
}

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

/** PDF: download in a browser; on the phone, the share sheet (save to Files, Drive, email …). */
export async function savePdf(r: Receipt) {
  const blob = await receiptPdf(r);
  if (Capacitor.isNativePlatform()) {
    const f = await writeCache(fileName(r), blob);
    const { Share } = await import('@capacitor/share');
    await Share.share({ title: fileName(r), url: f.uri, dialogTitle: 'Save or send the receipt' });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = fileName(r);
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** WhatsApp with the PDF attached. The owner's phone opens the client's chat; staff choose the chat. */
export async function sendWhatsApp(r: Receipt): Promise<'app' | 'share' | 'web'> {
  const blob = await receiptPdf(r);
  const phone = waNumber(r.client_phone);
  if (Capacitor.isNativePlatform()) {
    const f = await writeCache(fileName(r), blob);
    await Native.shareWhatsApp({ path: f.uri, text: shareText(r), phone });
    return 'app';
  }
  const file = new File([blob], fileName(r), { type: 'application/pdf' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: fileName(r), text: shareText(r) });
      return 'share';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'share';
    }
  }
  // computer: save the PDF and open WhatsApp with the message ready (attach the saved file there)
  await savePdf(r);
  window.open(`https://wa.me/${phone ?? ''}?text=${encodeURIComponent(shareText(r))}`, '_blank');
  return 'web';
}

/** Print: the phone's printing screen (Wi-Fi printers, receipt printers with a print app) or the browser's. */
export async function printReceipt(r: Receipt) {
  const html = receiptHtml(r);
  if (Capacitor.isNativePlatform()) {
    await Native.print({ html, name: r.receipt_no });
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
  }, 250);
}

/** 07xx / +2547xx → 2547xx (WhatsApp format) */
export function waNumber(p: string | null | undefined): string | null {
  const d = (p ?? '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('254')) return d;
  if (d.startsWith('0')) return '254' + d.slice(1);
  if (d.length === 9) return '254' + d;
  return d;
}
