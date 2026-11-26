import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { adminRead } from "@/server/go-backend";
import { ApiError } from "@/lib/api";
import { projectInput, statusLabel } from "@/schemas/project";
import { Badge } from "@/components/ui/badge";
import { ProjectDetail } from "@/components/projects/project-detail";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { id } = await params;
  const { tab } = await searchParams;
  const project = await adminRead<{
    status: keyof typeof statusLabel;
    name: string;
    clientName: string;
    selectionLimit: number;
    shootDate: string | null;
    selectionDeadline: string | null;
    _count: { photos: number; submissions: number };
    maxSize: number;
    uploadConcurrency: number;
  }>(`/api/projects/${encodeURIComponent(id)}?view=page`).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  });
  const values = projectInput.parse({ ...project, shootDate: project.shootDate?.slice(0, 10) ?? null });
  return <>
    <Link href="/projects" className="muted mb-4 inline-flex items-center gap-1.5 text-sm hover:underline"><ArrowLeft size={16} /> 项目管理</Link>
    <div className="page-title"><div><h1>{project.name}</h1><p>{project.clientName} · {project._count.photos} 张照片 · 精修额度 {project.selectionLimit} 张</p></div><Badge variant="outline">{statusLabel[project.status]}</Badge></div>
    <ProjectDetail id={id} values={values} status={project.status} tab={tab} photoCount={project._count.photos} submissions={project._count.submissions}
      maxSize={project.maxSize} limit={project.uploadConcurrency} />
  </>;
}
