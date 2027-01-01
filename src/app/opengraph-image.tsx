import { ImageResponse } from "next/og";
import { SITE_NAME, SITE_TAGLINE, SITE_URL } from "@/lib/seo";
import { Tako } from "@/components/gateway/logo";

export const alt = `${SITE_NAME} — ${SITE_TAGLINE}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// The default card also serves deployments with only hosted agents.
export default function Image() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "74px 88px",
          backgroundColor: "#faf9ff",
          fontFamily: "sans-serif",
          color: "#16161e",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", fontSize: 44, fontWeight: 700, letterSpacing: -2 }}>
            <span style={{ display: "flex", color: "#6238db", marginRight: 16 }}>
              <Tako size={64} />
            </span>
            {SITE_NAME}
          </div>
          <div style={{ display: "flex", fontSize: 26, color: "#6238db" }}>{new URL(SITE_URL).hostname}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontWeight: 800, fontSize: 114, letterSpacing: -6, color: "#6238db" }}>
            AI Gateway
          </div>
          <div style={{ display: "flex", fontSize: 47, letterSpacing: -1 }}>One key. Every call in view.</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", borderTop: "2px solid #e1e3ea", paddingTop: 30 }}>
          {["OpenAI-compatible chat", "A2A", "MCP"].map((label) => (
            <div
              key={label}
              style={{
                display: "flex",
                fontSize: 26,
                marginRight: 20,
                borderRadius: 16,
                border: "2px solid #e1d9fc",
                padding: "12px 22px",
                backgroundColor: "white",
              }}
            >
              {label}
            </div>
          ))}
        </div>
      </div>
    ),
    { ...size }
  );
}
