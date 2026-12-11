/** Look shared by every receipt (screen, PDF, print): Dantesras maroon and gold, the crown "D" logo, a QR code. */
export const BRAND = {
  maroon: '#7b1e2e', maroonDark: '#4a0f1b', gold: '#d9ad3c', goldLight: '#f0d27a', goldDark: '#9a7418',
  cream: '#f9efe6', ink: '#2b1a1d', mute: '#6b5a5c',
};
/** Where the QR codes lead: the app (salon receipts) and the school page (school receipts). */
export const SITE = 'https://itsmeyomie.github.io/Dantesras-beauty-hub/';
export const SCHOOL_SITE = SITE + 'portal/school';
export const LOGO_PATH = 'assets/school-logo.png';

const cache = new Map<string, Promise<string>>();

/** The crown "D" logo as a small picture (data address) that works inside PDFs and print pages. */
export function logoDataUrl(size = 360): Promise<string> {
  const key = 'logo' + size;
  if (!cache.has(key)) {
    cache.set(key, new Promise<string>((ok, bad) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = c.height = size;
        c.getContext('2d')!.drawImage(img, 0, 0, size, size);
        ok(c.toDataURL('image/png'));
      };
      img.onerror = () => bad(new Error('Could not load the logo'));
      img.src = new URL(LOGO_PATH, document.baseURI).href;
    }));
  }
  return cache.get(key)!;
}

/** A QR code (maroon on white) for an address. */
export function qrDataUrl(url: string, width = 240): Promise<string> {
  const key = 'qr' + width + url;
  if (!cache.has(key)) {
    cache.set(key, import('qrcode').then((m) => (m.default ?? m).toDataURL(url, { width, margin: 1, color: { dark: BRAND.maroonDark, light: '#ffffff' } })));
  }
  return cache.get(key)!;
}

/** Both pictures at once; a missing one never stops a receipt from showing. */
export async function brandImages(url: string): Promise<{ logo: string | null; qr: string | null }> {
  const [logo, qr] = await Promise.all([logoDataUrl().catch(() => null), qrDataUrl(url).catch(() => null)]);
  return { logo, qr };
}

/** The shared on-screen look, used by the salon and the school receipt sheets. */
export const RECEIPT_STYLES = `
  .rc { max-width: 340px; margin: 0 auto; background: #fffdf9; border: 1px solid rgba(123,30,46,.15); border-radius: 8px; overflow: hidden; font-size: .88rem; color: ${BRAND.ink};
    box-shadow: 0 6px 18px rgba(74,15,27,.12); }
  .rc .top { background: radial-gradient(circle at 50% 0%, #9b2c42, ${BRAND.maroon} 55%, ${BRAND.maroonDark}); text-align: center; padding: 14px 0 10px; color: ${BRAND.goldLight}; }
  .rc .top img { width: 132px; height: 132px; border-radius: 10px; box-shadow: 0 0 0 2px ${BRAND.gold}; display: block; margin: 0 auto; }
  .rc .top .nm { font: 700 1.05rem Georgia, serif; letter-spacing: .5px; display: block; margin-top: 6px; }
  .rc .top .pl { font-size: .68rem; letter-spacing: 2px; text-transform: uppercase; color: #f3dca0; }
  .rc .gold { height: 4px; background: linear-gradient(90deg, ${BRAND.goldDark}, ${BRAND.goldLight}, ${BRAND.goldDark}); }
  .rc .in { padding: 12px 16px 14px; }
  .c { text-align: center; } .s { font-size: .76rem; color: ${BRAND.mute}; }
  .ttl { color: ${BRAND.maroon}; font-weight: 700; letter-spacing: 2px; font-size: .9rem; }
  .void { color: #b3261e; font-weight: 700; margin-top: 6px; }
  hr { border: 0; border-top: 1px dashed #c9a96a; margin: 10px 0; }
  .ln { display: flex; justify-content: space-between; gap: 12px; padding: 2px 0; } .ln span:last-child { text-align: right; white-space: nowrap; }
  .ln span:first-child { overflow-wrap: anywhere; }
  .lab { font-size: .68rem; letter-spacing: 1.5px; text-transform: uppercase; color: ${BRAND.goldDark}; }
  .b { font-weight: 700; }
  .tot { background: ${BRAND.cream}; color: ${BRAND.maroon}; border-radius: 4px; padding: 6px 10px; margin-top: 6px; font-size: .95rem; }
  .bal { background: ${BRAND.maroon}; color: ${BRAND.goldLight}; border: 1px solid ${BRAND.gold}; border-radius: 4px; padding: 8px 10px; margin-top: 8px; font-size: .95rem; }
  .course { background: ${BRAND.cream}; border-left: 3px solid ${BRAND.maroon}; border-radius: 3px; padding: 7px 10px; margin: 8px 0; }
  .course .n { font-weight: 700; color: ${BRAND.maroon}; }
  .qr { display: flex; gap: 12px; align-items: center; margin-top: 4px; } .qr img { width: 88px; height: 88px; flex: none; }
  .qr div { font-size: .74rem; color: #5a4a4c; line-height: 1.4; }
  .ft { text-align: center; font-size: .74rem; color: ${BRAND.mute}; margin-top: 10px; } .ft b { color: ${BRAND.maroon}; }
  .acts { max-width: 340px; margin: 14px auto 0; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; }
  .acts ion-button { margin: 0; }
  @media (max-width: 360px) { .acts { grid-template-columns: 1fr; } }
`;
