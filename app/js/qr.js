// QR codes for the TV's sign-in screen, so the iPad camera can open the
// approval page instead of someone typing a long code.
export async function qrDataUrl(text, { cell = 6, margin = 2 } = {}) {
  const { default: qrcode } = await import("../vendor/qrcode.mjs");
  const qr = qrcode(0, "M");
  qr.addData(String(text));
  qr.make();
  return qr.createDataURL(cell, margin);
}
