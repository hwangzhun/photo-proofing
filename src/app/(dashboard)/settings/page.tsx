import Link from "next/link";
import { Building2, Database, Stamp } from "lucide-react";
import { StorageForm } from "@/components/settings/storage-form";
import { WatermarkForm } from "@/components/settings/watermark-form";
import { WorkspaceForm } from "@/components/settings/workspace-form";
import { buttonVariants } from "@/components/ui/button";
import { watermarkInput } from "@/schemas/workspace";
import { db } from "@/server/db";
import { admin } from "@/server/http";
import { storageSettings } from "@/server/services/storage-settings";
import { signedImage } from "@/server/storage/objects";
import { ossCustomEndpoints } from "@/lib/storage-endpoints";

const sections = [
  { id: "studio", title: "工作室", icon: Building2 },
  { id: "watermark", title: "水印", icon: Stamp },
  { id: "storage", title: "对象存储", icon: Database },
] as const;

export default async function Settings({
  searchParams,
}: {
  searchParams: Promise<{ section?: string }>;
}) {
  const user = await admin();
  const section = (await searchParams).section;
  const active = sections.find(({ id }) => id === section)?.id ?? "studio";
  const workspace =
    active === "storage"
      ? null
      : await db.workspaceSettings.findUnique({
          where: { ownerId: user.id },
        });
  const studioName = workspace?.studioName || "摄影工作室";
  const configs = active === "storage" ? await storageSettings(user.id) : [];
  return (
    <>
      <div className="page-title">
        <div>
          <h1>系统设置</h1>
        </div>
      </div>
      <nav aria-label="系统设置分类" className="mb-5 flex flex-wrap gap-2">
        {sections.map(({ id, title, icon: Icon }) => (
          <Link
            key={id}
            href={id === "studio" ? "/settings" : `/settings?section=${id}`}
            aria-current={active === id ? "page" : undefined}
            className={buttonVariants({
              variant: active === id ? "secondary" : "ghost",
            })}
          >
            <Icon aria-hidden="true" />
            {title}
          </Link>
        ))}
      </nav>
      {active === "studio" && (
        <WorkspaceForm
          key={workspace?.updatedAt.toISOString()}
          studioName={studioName}
          timezone={workspace?.timezone || "Asia/Shanghai"}
          logo={workspace?.logo ? await signedImage(workspace.logo) : null}
        />
      )}
      {active === "watermark" && (
        <WatermarkForm
          studioName={studioName}
          hasLogo={Boolean(workspace?.logo)}
          initial={watermarkInput.parse(workspace?.defaultWatermark || {})}
        />
      )}
      {active === "storage" && (
        <StorageForm
          key={configs.find((config) => config.active)?.id ?? "local"}
          configs={configs}
          ossEndpoints={ossCustomEndpoints()}
        />
      )}
    </>
  );
}
