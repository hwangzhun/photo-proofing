/* eslint-disable @next/next/no-img-element -- Authorized, resized S3 derivatives. */
import type { ComponentProps } from "react";
import { Aperture, Link2Off } from "lucide-react";
import { formatDate } from "@/lib/dates";
import { GalleryEntry } from "@/components/gallery/entry";
import { Gallery } from "@/components/gallery/gallery";
import { ApiError } from "@/lib/api";
import { goRead } from "@/server/go-backend";

type GalleryData = {
  project: Omit<ComponentProps<typeof Gallery>["project"], "date"> & {
    shootDate: string | null;
  };
  initial: ComponentProps<typeof Gallery>["initial"] | null;
  passwordRequired: boolean;
  cover: string | null;
};

async function loadGallery(token: string): Promise<GalleryData | null> {
  try {
    return await goRead<GalleryData>(
      `/api/gallery/${encodeURIComponent(token)}/page`,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export default async function GalleryPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const data = await loadGallery(token);
  if (!data)
    return (
      <main className="gallery-theme gallery-entry">
        <div className="gallery-entry-card">
          <Link2Off className="mb-3" />
          <h1>选片链接不可用</h1>
          <p>请联系摄影师获取新的选片链接。</p>
        </div>
      </main>
    );
  const {
    project: { shootDate, ...details },
    cover,
    initial,
    passwordRequired,
  } = data;
  const project = { ...details, date: formatDate(shootDate, "UTC") };
  const { studio, logoUrl } = project;
  return (
    <main className="gallery-theme">
      {initial ? (
        <Gallery token={token} project={project} initial={initial} />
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
            <GalleryEntry token={token} passwordRequired={passwordRequired} />
          </div>
        </div>
      )}
    </main>
  );
}
