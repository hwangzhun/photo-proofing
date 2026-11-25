"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { json } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { useTimeZone } from "@/components/layout/time-zone";
import { ProjectForm, type ProjectValues } from "./project-form";
import { PhotoManager } from "./photo-manager";
import { Tasks } from "@/components/retouch/tasks";
import { Results } from "./results";
import { SharePanel } from "./share-panel";

export function ProjectDetail({
  id,
  values,
  status,
  tab,
  photoCount,
  submissions,
  maxSize,
  limit,
}: {
  id: string;
  values: ProjectValues;
  status: string;
  tab?: string;
  photoCount: number;
  submissions: number;
  maxSize: number;
  limit: number;
}) {
  const router = useRouter();
  const timeZone = useTimeZone();
  const [busy, setBusy] = useState(false);
  async function mutate(method: string, data?: object) {
    setBusy(true);
    try {
      await json(`/api/projects/${id}`, method, data);
      if (method === "DELETE") router.push("/projects");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  const initial = [
    "overview",
    "photos",
    "results",
    "retouch",
    "settings",
  ].includes(tab || "")
    ? tab
    : "overview";
  return (
    <Tabs defaultValue={initial}>
      <div className="mb-4 overflow-x-auto">
        <TabsList>
          <TabsTrigger value="overview">项目概览</TabsTrigger>
          <TabsTrigger value="photos">照片管理</TabsTrigger>
          <TabsTrigger value="results">客户选片</TabsTrigger>
          <TabsTrigger value="retouch">修图任务</TabsTrigger>
          <TabsTrigger value="settings">项目设置</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="overview" className="grid gap-4">
        <SharePanel
          projectId={id}
          projectClient={values.clientName}
          archived={status === "ARCHIVED"}
        />
        <div className="surface p-5">
          <h2 className="font-semibold">项目概览</h2>
          <p className="muted mt-3 whitespace-pre-wrap text-sm">
            {values.description || "暂无项目描述"}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-4 border-t pt-4 text-sm sm:grid-cols-4">
            <div>
              <dt className="muted">拍摄日期</dt>
              <dd>{formatDate(values.shootDate, "UTC")}</dd>
            </div>
            <div>
              <dt className="muted">选片截止日期</dt>
              <dd>{formatDate(values.selectionDeadline, timeZone, true)}</dd>
            </div>
            <div>
              <dt className="muted">可浏览照片</dt>
              <dd>{photoCount} 张</dd>
            </div>
            <div>
              <dt className="muted">提交次数</dt>
              <dd>{submissions}</dd>
            </div>
          </dl>
        </div>
      </TabsContent>
      <TabsContent value="photos">
        <PhotoManager
          id={id}
          maxSize={maxSize}
          limit={limit}
          archived={status === "ARCHIVED"}
        />
      </TabsContent>
      <TabsContent value="results">
        <Results projectId={id} />
      </TabsContent>
      <TabsContent value="retouch">
        <Tasks projectId={id} />
      </TabsContent>
      <TabsContent value="settings">
        <div className="surface mb-4 max-w-3xl p-5">
          <ProjectForm
            key={JSON.stringify(values)}
            id={id}
            values={values}
            onSaved={() => {
              toast.success("项目设置已保存");
              router.refresh();
            }}
          />
        </div>
        <div className="surface flex max-w-3xl flex-wrap items-center justify-between gap-2 p-4">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              mutate("PATCH", {
                status: status === "ARCHIVED" ? "DRAFT" : "ARCHIVED",
              })
            }
          >
            {status === "ARCHIVED" ? "取消归档" : "归档项目"}
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="destructive" disabled={busy}>
                删除项目
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>删除这个项目？</AlertDialogTitle>
                <AlertDialogDescription>
                  项目、照片、客户选片及修图记录会永久删除，分享链接会立即失效。
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction onClick={() => mutate("DELETE")}>
                  确认删除项目
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </TabsContent>
    </Tabs>
  );
}
