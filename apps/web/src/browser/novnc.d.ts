// noVNC ships no types; the view uses only the part described by RfbLike in live.ts.
declare module "@novnc/novnc" {
  const RFB: unknown;
  export default RFB;
}
