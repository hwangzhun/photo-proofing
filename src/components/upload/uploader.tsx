"use client";
import { useEffect, useRef, useState } from "react";
import Uppy from "@uppy/core";
import type { UppyFile } from "@uppy/core";
import AwsS3 from "@uppy/aws-s3";
import Dashboard from "@uppy/react/dashboard";
import zhCN from "@uppy/locales/lib/zh_CN";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { json } from "@/lib/api";
import "@uppy/core/css/style.min.css";
import "@uppy/dashboard/css/style.min.css";

type Meta = { uploadId?: string; relativePath?: string };
type Body = Record<string, unknown>;
type FileEntry = UppyFile<Meta, Body>;
const upload = <T,>(action: string, data: object) =>
  json<T>("/api/uploads", "POST", { action, ...data });

export function Uploader({
  projectId,
  limit,
  maxSize,
  onChange,
}: {
  projectId: string;
  limit: number;
  maxSize: number;
  onChange: () => void;
}) {
  const callback = useRef(onChange);
  useEffect(() => {
    callback.current = onChange;
  }, [onChange]);
  const folder = useRef<HTMLInputElement>(null);
  const [uppy, setUppy] = useState<Uppy<Meta, Body> | null>(null);
  const [pending, setPending] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    const instance = new Uppy<Meta, Body>({
      id: projectId,
      locale: zhCN,
      restrictions: {
        maxFileSize: maxSize,
        allowedFileTypes: [
          "image/jpeg",
          "image/png",
          "image/webp",
          ".jpg",
          ".jpeg",
          ".png",
          ".webp",
        ],
      },
    });
    function fileId(file: FileEntry) {
      if (file.meta.uploadId) return file.meta.uploadId;
      const uploadId = crypto.randomUUID();
      instance.setFileMeta(file.id, { uploadId });
      return uploadId;
    }
    function start<T>(file: FileEntry, multipart: boolean) {
      return upload<T>("init", {
        id: fileId(file),
        projectId,
        name: file.name,
        type: file.type,
        size: file.size,
        multipart,
      });
    }
    instance.use(AwsS3, {
      limit,
      shouldUseMultipart: (file) => (file.size || 0) >= 16 * 1024 ** 2,
      getUploadParameters: (file) => start(file, false),
      createMultipartUpload: (file) => start(file, true),
      signPart: (_file, { key, uploadId, partNumber }) =>
        upload("part", { photoId: key, uploadId, part: partNumber }),
      listParts: (_file, { key, uploadId }) =>
        upload("list", { photoId: key, uploadId }),
      abortMultipartUpload: async (file, { key, uploadId }) => {
        await upload("abort", { photoId: key, uploadId });
        if (instance.getFile(file.id))
          instance.setFileMeta(file.id, { uploadId: undefined });
      },
      completeMultipartUpload: (_file, { key, uploadId, parts }) =>
        upload("completeMultipart", { photoId: key, uploadId, parts }),
    });
    instance.addPostProcessor(async (fileIds) => {
      await Promise.all(
        fileIds.map(async (id) => {
          const file = instance.getFile(id);
          if (
            !file ||
            file.error ||
            !file.meta.uploadId ||
            !file.progress.uploadComplete
          )
            return;
          const photoId = file.meta.uploadId;
          try {
            await upload("complete", { photoId });
          } catch (error) {
            toast.error(
              `${file.name}：${error instanceof Error ? error.message : "上传确认失败"}`,
            );
            setPending((files) => ({ ...files, [photoId]: file.name }));
          }
        }),
      );
      callback.current();
    });
    const handle = requestAnimationFrame(() => setUppy(instance));
    return () => {
      cancelAnimationFrame(handle);
      instance.destroy();
    };
  }, [projectId, limit, maxSize]);
  if (!uppy) return <p className="p-4 text-sm">正在加载上传工具…</p>;
  async function retryConfirmation() {
    setConfirming(true);
    try {
      const completed = await Promise.all(
        Object.keys(pending).map(async (photoId) => {
          try {
            await upload("complete", { photoId });
            return photoId;
          } catch {
            return null;
          }
        }),
      );
      setPending((files) =>
        Object.fromEntries(
          Object.entries(files).filter(([id]) => !completed.includes(id)),
        ),
      );
      if (completed.includes(null))
        toast.error("部分照片确认失败，请检查网络后重试");
      callback.current();
    } finally {
      setConfirming(false);
    }
  }
  return (
    <div className="grid gap-2">
      {Object.keys(pending).length > 0 && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm"
        >
          <span>等待确认 {Object.keys(pending).length} 张照片</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={confirming}
            onClick={retryConfirmation}
          >
            重试上传确认
          </Button>
        </div>
      )}
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          onClick={() => folder.current?.click()}
        >
          选择文件夹
        </Button>
      </div>
      <input
        type="file"
        ref={folder}
        hidden
        multiple
        {...{ webkitdirectory: "" }}
        onChange={(event) => {
          for (const file of Array.from(event.currentTarget.files || [])) {
            try {
              uppy.addFile({
                source: "folder",
                name: file.name,
                type: file.type,
                data: file,
                meta: { relativePath: file.webkitRelativePath },
              });
            } catch {
              /* Uppy reports restriction errors in the dashboard. */
            }
          }
          event.currentTarget.value = "";
        }}
      />
      <Dashboard
        uppy={uppy}
        proudlyDisplayPoweredByUppy={false}
        height={380}
        width="100%"
        theme="auto"
      />
    </div>
  );
}
