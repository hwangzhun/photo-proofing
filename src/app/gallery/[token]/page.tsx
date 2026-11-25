/* eslint-disable @next/next/no-img-element -- Authorized, resized S3 derivatives. */
import { cookies } from "next/headers";
import { Aperture, Link2Off } from "lucide-react";
import { db } from "@/server/db";
import { HttpError } from "@/server/http";
import { formatDate } from "@/lib/dates";
import { cookieValid, findShare, shareCookie } from "@/server/services/shares";
import { gallerySettings, summary } from "@/server/services/selections";
import { signedImage } from "@/server/storage/objects";
import { GalleryEntry } from "@/components/gallery/entry";
import { Gallery } from "@/components/gallery/gallery";

export default async function GalleryPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const link = await findShare(token).catch((error: unknown) => {
    if (error instanceof HttpError) return null;
    throw error;
  });
  if (!link)
    return (
      <main className="gallery-theme gallery-entry">
        <div className="gallery-entry-card">
          <Link2Off className="mb-3" />
          <h1>选片链接不可用</h1>
          <p>请联系摄影师获取新的选片链接。</p>
        </div>
      </main>
    );
  const settings = gallerySettings(link);
  const studio = link.project.owner.workspace?.studioName || "摄影工作室";
  const logo = link.project.owner.workspace?.logo;
  const logoUrl = logo ? await signedImage(logo) : null;
  const project = {
    name: link.project.name,
    client: link.selection.clientName,
    studio,
    logoUrl,
    description: link.project.description,
    date: formatDate(link.project.shootDate, "UTC"),
    limit: link.project.selectionLimit,
    extraAllowed: link.project.allowExtraSelection,
    price: link.project.extraSelectionPrice,
    exact: link.project.requireExactCount,
    settings,
  };
  const cookie = (await cookies()).get(shareCookie(link.id))?.value;
  const authorized = cookieValid(cookie, link.id, link.selection.id);
  let cover: string | null = null;
  if (!authorized && !link.passwordHash) {
    const photo = await db.photo.findFirst({
      where: {
        projectId: link.projectId,
        processingStatus: "READY",
        ...(link.project.coverPhotoId ? { id: link.project.coverPhotoId } : {}),
      },
      orderBy: { createdAt: "asc" },
      include: {
        variants: {
          where: { type: settings.watermark ? "WATERMARK_PREVIEW" : "PREVIEW" },
        },
      },
    });
    const storageKey = photo?.variants[0]?.storageKey;
    if (storageKey) cover = await signedImage(storageKey);
  }

  return (
    <main className="gallery-theme">
      {authorized ? (
        <Gallery
          token={token}
          project={project}
          initial={JSON.parse(JSON.stringify(await summary(link)))}
        />
      ) : (
        <div className="gallery-entry">
          <div className="gallery-entry-card">
            <div className="gallery-studio">
              {logoUrl ? <img src={logoUrl} alt="" /> : <Aperture size={21} />}
              {studio}
            </div>
            {cover && <img className="gallery-cover" src={cover} alt="" />}
            <h1>{project.name}</h1>
            <p>
              {project.client}
              {project.date !== "—" && ` · ${project.date}`}
            </p>
            {project.description && (
              <p className="whitespace-pre-wrap">{project.description}</p>
            )}
            <GalleryEntry
              token={token}
              passwordRequired={!!link.passwordHash}
            />
          </div>
        </div>
      )}
    </main>
  );
}
