import qrcode from "qrcode-generator";

/**
 * A QR code drawn in the browser as one SVG path, so the secret it carries never leaves the page (no image service) and no
 * inline styles or markup strings are needed (CSP 'self').
 */
export function QrCode({ text, label, size = 200, describedBy }: {
  text: string; label: string; size?: number;
  /** #337 [automapal-orcie-fe-2]: the id of the same code as text on screen, read as the picture's description (a text alternative). */
  describedBy?: string | undefined;
}) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const margin = 4;
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + margin} ${r + margin}h1v1h-1z`;
  const box = n + margin * 2;
  return (
    <svg className="qr" data-testid="qr-code" role="img" aria-label={label} aria-describedby={describedBy} width={size} height={size} viewBox={`0 0 ${box} ${box}`} shapeRendering="crispEdges">
      <title>{label}</title>
      <rect width={box} height={box} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}
