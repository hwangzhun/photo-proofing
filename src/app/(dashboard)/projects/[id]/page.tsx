import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { admin } from "@/server/http";
import { db } from "@/server/db";
import { numberEnv } from "@/server/storage/s3";
import { projectInput, statusLabel } from "@/schemas/project";
import { Badge } from "@/components/ui/badge";
import { ProjectDetail } from "@/components/projects/project-detail";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { id } = await params;
  const { tab } = await searchParams;
  const user = await admin();
  const project = await db.project.findFirst({ where: { id, ownerId: user.id }, include: {
    _count: { select: { photos: { where: { processingStatus: "READY" } }, submissions: true } },
  } });
  if (!project) notFound();
  const values = projectInput.parse({ ...project, shootDate: project.shootDate?.toISOString().slice(0, 10) || null, selectionDeadline: project.selectionDeadline?.toISOString() || null });
  return <>
    <Link href="/projects" className="muted mb-4 inline-flex items-center gap-1.5 text-sm hover:underline"><ArrowLeft size={16} /> 项目管理</Link>
    <div className="page-title"><div><h1>{project.name}</h1><p>{project.clientName} · {project._count.photos} 张照片 · 精修额度 {project.selectionLimit} 张</p></div><Badge variant="outline">{statusLabel[project.status]}</Badge></div>
    <ProjectDetail id={id} values={values} status={project.status} tab={tab} photoCount={project._count.photos} submissions={project._count.submissions}
      maxSize={numberEnv("UPLOAD_MAX_SIZE", 50 * 1024 ** 2, 2_000_000_000)} limit={numberEnv("UPLOAD_CONCURRENCY", 3, 12)} />
  </>;
}
