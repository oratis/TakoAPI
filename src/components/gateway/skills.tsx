"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import type { getHomeData } from "@/lib/catalog";
import SkillCard from "@/components/ui/SkillCard";

type Cards = Awaited<ReturnType<typeof getHomeData>>["topSkills"];
export function SkillShelf({ top, latest }: { top: Cards; latest: Cards }) {
  const [newest, setNewest] = useState(false),
    t = useTranslations("Skills");
  return (
    <>
      <div className="switch mb-4">
        <button aria-pressed={!newest} onClick={() => setNewest(false)}>
          {t("sortPopular")}
        </button>
        <button aria-pressed={newest} onClick={() => setNewest(true)}>
          {t("sortLatest")}
        </button>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {(newest ? latest : top).map((skill) => (
          <SkillCard key={skill.id} skill={skill} showDownloads={!newest} />
        ))}
      </div>
    </>
  );
}
