import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { OG_IMAGE } from "@/lib/site";

// The link preview for every page (WhatsApp, social networks, chat apps), made at build time.
export const alt = OG_IMAGE.alt;
export const size = { width: OG_IMAGE.width, height: OG_IMAGE.height };
export const contentType = "image/png";

export default async function OpengraphImage() {
  const icon = await readFile(join(process.cwd(), "public/icons/icon-512x512.png"));
  const iconSrc = `data:image/png;base64,${icon.toString("base64")}`;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          gap: 64,
          padding: "0 96px",
          color: "#fafafa",
          backgroundColor: "#121212",
          // Blue → purple, as on the sign-in page.
          backgroundImage:
            "radial-gradient(circle at 85% 15%, rgba(165, 94, 196, 0.35), transparent 55%), radial-gradient(circle at 10% 95%, rgba(91, 155, 199, 0.25), transparent 50%)",
        }}
      >
        <img src={iconSrc} width={260} height={260} alt="" style={{ borderRadius: 56 }} />
        <div style={{ display: "flex", flexDirection: "column", gap: 20, maxWidth: 680 }}>
          <div style={{ fontSize: 96, fontWeight: 700, letterSpacing: "-0.03em" }}>ChatLDS</div>
          <div style={{ fontSize: 40, lineHeight: 1.3, color: "#d4d4d8" }}>
            Ask anything about The Church of Jesus Christ of Latter-day Saints.
          </div>
          <div style={{ fontSize: 30, color: "#a1a1aa", marginTop: 12 }}>
            Independent AI assistant · chatlds.it
          </div>
        </div>
      </div>
    ),
    size
  );
}
