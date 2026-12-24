import { describe, expect, it } from "vitest";
import { legalText, type LegalDoc } from "@/lib/legal";

const docs: LegalDoc[] = ["terms", "privacy", "refunds"];
const operator = { name: "Example Ltd", country: "Exampleland", contactEmail: "help@example.test" };
const flat = (doc: LegalDoc, locale: string, op: typeof operator | null) =>
  JSON.stringify(legalText(doc, locale, op).sections);

describe("legalText", () => {
  it("has Chinese for Chinese readers and the binding English for everyone else", () => {
    expect(legalText("terms", "zh").lang).toBe("zh");
    for (const locale of ["en", "ar", "de"]) expect(legalText("terms", locale).lang).toBe("en");
  });

  it.each(docs)("covers the same points in both languages: %s", (doc) => {
    const shape = (locale: string) => legalText(doc, locale, null).sections.map((s) => s.body.length);
    expect(shape("zh")).toEqual(shape("en"));
  });

  it("names the operator once there is one, and leaves no placeholder behind", () => {
    for (const locale of ["en", "zh"]) {
      expect(flat("terms", locale, operator)).toContain("Example Ltd");
      for (const doc of docs) {
        expect(flat(doc, locale, operator)).toContain("help@example.test");
        expect(flat(doc, locale, operator)).not.toMatch(/will be (published|stated)|公布/);
      }
    }
  });
});
