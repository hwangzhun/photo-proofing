import { WorkspaceForm } from "@/components/settings/workspace-form";
import { watermarkInput } from "@/schemas/workspace";
import { db } from "@/server/db";
import { admin } from "@/server/http";
import { signedImage } from "@/server/storage/s3";
export default async function Settings() {
  const user = await admin();
  const workspace = await db.workspaceSettings.findUnique({
    where: { ownerId: user.id },
  });
  return (
    <>
      <div className="page-title">
        <div>
          <h1>系统设置</h1>
          <p>管理工作室品牌和项目默认水印。</p>
        </div>
      </div>
      <WorkspaceForm
        studioName={workspace?.studioName || "摄影工作室"}
        timezone={workspace?.timezone || "Asia/Shanghai"}
        logo={workspace?.logo ? await signedImage(workspace.logo) : null}
        watermark={watermarkInput.parse(workspace?.defaultWatermark || {})}
      />
    </>
  );
}
