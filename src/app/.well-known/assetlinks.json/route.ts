// Android opens /share/ links in the app whose name and signature are here (docs/MOBILE.md).
export function GET() {
  const target =
    process.env.VERCEL_ENV === "production"
      ? {
          package_name: "it.chatlds.app",
          // Google Play's signing keys, not our upload key. Which one a phone sees depends on its Android version.
          sha256_cert_fingerprints: [
            "14:56:A8:D7:E0:FF:EF:F1:A9:2D:96:CC:77:4D:D1:A7:8D:49:BF:3B:05:8C:57:43:66:19:29:72:1A:82:E8:FC",
            "49:83:5A:54:D1:46:F5:19:7D:DB:BA:6B:FD:83:11:0F:2F:AD:40:18:50:74:2C:72:68:D5:2C:53:94:25:E2:21",
            "24:65:83:F6:FE:6D:70:C7:34:E6:83:79:27:99:9E:FC:23:EA:C5:8E:AD:23:39:00:F5:1C:A5:B9:C4:05:3C:CC",
          ],
        }
      : {
          package_name: "it.chatlds.app.dev",
          // The debug key of the Mac that builds the dev app.
          sha256_cert_fingerprints: [
            "2A:BE:04:C9:48:FF:C1:3D:42:AC:4B:24:B5:29:4E:93:D7:45:35:01:E9:D6:D6:2F:27:55:49:28:51:DE:AA:9F",
          ],
        };
  return Response.json([
    { relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", ...target } },
  ]);
}
