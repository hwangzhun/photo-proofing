"use client";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Camera,
  Check,
  ImageIcon,
  LoaderCircle,
  Plus,
  Star,
  Trash2,
  Upload,
} from "lucide-react";
import { useDeferredValue, useState } from "react";
import { toast } from "sonner";
import { ApiError, api, json } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Uploader } from "../upload/uploader";
import { filters, selectionLabels } from "@/schemas/project";

export type PhotoItem = {
  id: string;
  filename: string;
  groupId: string | null;
  group: string | null;
  width: number;
  height: number;
  thumb: string | null;
  recommended: boolean;
  status: "READY" | "UPLOADING" | "QUEUED" | "FAILED";
  error: string | null;
  selection: {
    status: "UNDECIDED" | "SELECTED" | "MAYBE" | "REJECTED";
    isFavorite: boolean;
    note: string;
  };
};
export type PhotoPage = { items: PhotoItem[]; nextCursor: string | null };
type Group = { id: string; name: string };

export function PhotoManager({
  id,
  maxSize,
  limit,
  archived,
}: {
  id: string;
  maxSize: number;
  limit: number;
  archived: boolean;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("name");
  const [group, setGroup] = useState("all");
  const [session, setSession] = useState("");
  const [filter, setFilter] = useState("all");
  const [checked, setChecked] = useState<string[]>([]);
  const [upload, setUpload] = useState(false);
  const [groupDialog, setGroupDialog] = useState(false);
  const [newGroup, setNewGroup] = useState("");
  const [groupEdit, setGroupEdit] = useState("");
  const [deleteText, setDeleteText] = useState("");
  const [photoPreview, setPhotoPreview] = useState<PhotoItem>();
  const [busy, setBusy] = useState(false);
  const q = useDeferredValue(query);
  const client = useQueryClient();
  const base = `/api/projects/${id}`;
  const selections = useQuery({
    queryKey: ["results-meta", id],
    queryFn: () =>
      api<{ sessions: { id: string; clientName: string }[] }>(
        base + "/results",
      ),
  });
  const photos = useInfiniteQuery({
    queryKey: ["admin-photos", id, q, sort, group, session, filter],
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ q, sort, filter });
      if (group !== "all") params.set("group", group);
      if (session) params.set("session", session);
      if (pageParam) params.set("cursor", pageParam);
      return api<PhotoPage>(base + "/photos?" + params);
    },
    getNextPageParam: (page) => page.nextCursor,
    refetchInterval: (data) =>
      data.state.data?.pages.some((page) =>
        page.items.some(
          (photo) => photo.status === "QUEUED" || photo.status === "UPLOADING",
        ),
      )
        ? 2200
        : 120000,
  });
  const groups = useQuery({
    queryKey: ["groups", id],
    queryFn: () => api<Group[]>(base + "/groups"),
  });
  const refresh = () =>
    client.invalidateQueries({ queryKey: ["admin-photos", id] });
  const items = photos.data?.pages.flatMap((page) => page.items) || [];
  async function change(data: object, clear = false) {
    setBusy(true);
    try {
      await json(base + "/photos", "PATCH", data);
      if (clear) setChecked([]);
      setDeleteText("");
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === "CONFIRM_SELECTIONS")
        setDeleteText(e.message);
      else toast.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  function toggle(photoId: string) {
    setChecked((prev) =>
      prev.includes(photoId)
        ? prev.filter((p) => p !== photoId)
        : [...prev, photoId].slice(0, 500),
    );
  }
  return (
    <section>
      <div className="surface mb-3 flex flex-wrap items-center gap-2 p-2.5">
        <Input
          className="min-w-28 flex-1"
          placeholder="搜索文件名"
          aria-label="搜索文件名"
          maxLength={240}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Select value={sort} onValueChange={setSort}>
          <SelectTrigger aria-label="照片排序">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="name">文件名</SelectItem>
            <SelectItem value="capture">拍摄时间</SelectItem>
            <SelectItem value="upload">上传时间</SelectItem>
          </SelectContent>
        </Select>
        <Select value={group} onValueChange={setGroup}>
          <SelectTrigger aria-label="照片分组">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部分组</SelectItem>
            {groups.data?.map((g) => (
              <SelectItem key={g.id} value={g.id}>
                {g.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!!selections.data?.sessions.length && (
          <Select
            value={session || "none"}
            onValueChange={(value) => {
              setSession(value === "none" ? "" : value);
              setFilter("all");
              setChecked([]);
            }}
          >
            <SelectTrigger aria-label="客户选片会话">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">客户选片会话</SelectItem>
              {selections.data.sessions.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.clientName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {session && (
          <Select
            value={filter}
            onValueChange={(value) => {
              setFilter(value);
              setChecked([]);
            }}
          >
            <SelectTrigger aria-label="客户选片状态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {filters
                .filter(([key]) => key !== "recommended")
                .map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {key === "favorite" ? "客户收藏" : label}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        )}
        <Dialog open={groupDialog} onOpenChange={setGroupDialog}>
          <DialogTrigger asChild>
            <Button variant="outline">
              <Plus /> 分组管理
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>照片分组</DialogTitle>
            </DialogHeader>
            <form
              className="grid gap-3"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await json(base + "/groups", "POST", {
                    name: newGroup,
                    id: groupEdit || undefined,
                  });
                  setNewGroup("");
                  setGroupEdit("");
                  await groups.refetch();
                  await refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : "保存失败");
                }
              }}
            >
              <div className="flex gap-2">
                <Input
                  aria-label="分组名称"
                  placeholder="新增分组名称"
                  value={newGroup}
                  required
                  maxLength={80}
                  onChange={(e) => setNewGroup(e.target.value)}
                />
                <Button>{groupEdit ? "重命名" : "添加"}</Button>
              </div>
              {groups.data?.map((g) => (
                <div
                  className="flex items-center gap-2 border-b pb-2"
                  key={g.id}
                >
                  <span className="flex-1 text-sm">{g.name}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setGroupEdit(g.id);
                      setNewGroup(g.name);
                    }}
                  >
                    编辑
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={async () => {
                      try {
                        await json(base + "/groups", "DELETE", { id: g.id });
                        if (group === g.id) setGroup("all");
                        await groups.refetch();
                        await refresh();
                      } catch (e) {
                        toast.error(
                          e instanceof Error ? e.message : "删除失败",
                        );
                      }
                    }}
                  >
                    移出分组
                  </Button>
                </div>
              ))}
            </form>
          </DialogContent>
        </Dialog>
        {!archived && (
          <Dialog open={upload} onOpenChange={setUpload}>
            <DialogTrigger asChild>
              <Button>
                <Upload /> 上传照片
              </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-3xl">
              <DialogHeader>
                <DialogTitle>批量上传照片</DialogTitle>
              </DialogHeader>
              <Uploader
                projectId={id}
                limit={limit}
                maxSize={maxSize}
                onChange={() => {
                  void refresh();
                }}
              />
            </DialogContent>
          </Dialog>
        )}
      </div>
      {checked.length > 0 && (
        <div className="surface mb-3 flex flex-wrap items-center gap-2 p-2 text-sm">
          <strong className="px-1">已勾选 {checked.length} 张</strong>
          <Button variant="ghost" onClick={() => setChecked([])}>
            取消勾选
          </Button>
          <Select
            value=""
            onValueChange={(target) =>
              void change(
                {
                  action: "group",
                  ids: checked,
                  groupId: target === "none" ? null : target,
                },
                true,
              )
            }
          >
            <SelectTrigger aria-label="批量移动分组">
              <SelectValue placeholder="移动分组" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">无分组</SelectItem>
              {groups.data?.map((g) => (
                <SelectItem key={g.id} value={g.id}>
                  {g.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            disabled={busy}
            variant="outline"
            onClick={() =>
              void change(
                { action: "recommend", ids: checked, recommend: true },
                true,
              )
            }
          >
            <Star /> 推荐
          </Button>
          <Button
            disabled={busy}
            variant="outline"
            onClick={() =>
              void change(
                { action: "recommend", ids: checked, recommend: false },
                true,
              )
            }
          >
            取消推荐
          </Button>
          <Button
            disabled={busy}
            variant="outline"
            onClick={() =>
              setDeleteText(`是否删除选中的 ${checked.length} 张照片？`)
            }
          >
            <Trash2 /> 删除
          </Button>
        </div>
      )}
      {photos.isPending ? (
        <div className="empty">
          <LoaderCircle className="animate-spin" />
          <strong>正在加载照片</strong>
        </div>
      ) : photos.isError ? (
        <div className="surface empty">
          <strong>照片加载失败</strong>
          <Button onClick={() => photos.refetch()}>重试</Button>
        </div>
      ) : !items.length ? (
        <div className="surface empty">
          <ImageIcon size={30} />
          <strong>
            {q || group !== "all" || filter !== "all"
              ? "没有符合条件的照片"
              : "还没有照片"}
          </strong>
        </div>
      ) : (
        <>
          <div className="mb-2 flex items-center gap-2 px-1 text-sm">
            <Checkbox
              aria-label="勾选当前照片"
              checked={
                items.length > 0 && items.every((p) => checked.includes(p.id))
              }
              onCheckedChange={(value) =>
                setChecked(value ? items.slice(0, 500).map((p) => p.id) : [])
              }
            />
            勾选当前照片
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {items.map((photo) => (
              <div
                key={photo.id}
                className="surface relative min-w-0 overflow-hidden"
              >
                <Checkbox
                  className="absolute left-2 top-2 z-10 bg-background"
                  aria-label={`勾选 ${photo.filename}`}
                  checked={checked.includes(photo.id)}
                  onCheckedChange={() => toggle(photo.id)}
                />
                <button
                  type="button"
                  disabled={photo.status !== "READY"}
                  aria-label={`查看 ${photo.filename}`}
                  onClick={() => setPhotoPreview(photo)}
                  className="grid aspect-[4/3] w-full place-items-center bg-muted"
                >
                  {photo.thumb ? (
                    <Thumbnail photo={photo} />
                  ) : (
                    <ImageIcon className="muted" />
                  )}
                </button>
                <div className="p-2.5">
                  <div className="flex items-center gap-1.5">
                    <strong
                      className="flex-1 truncate text-xs"
                      title={photo.filename}
                    >
                      {photo.filename}
                    </strong>
                    {photo.recommended && (
                      <span title="摄影师推荐">
                        <Star size={13} />
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex min-h-7 flex-wrap items-center gap-1.5">
                    {photo.group && (
                      <Badge variant="outline">{photo.group}</Badge>
                    )}
                    {session && photo.status === "READY" && (
                      <Badge variant="outline">
                        {selectionLabels[photo.selection.status]}
                      </Badge>
                    )}
                    {photo.status === "READY" ? (
                      <Button
                        size="icon"
                        variant="ghost"
                        title="设为封面"
                        aria-label={`设为封面 ${photo.filename}`}
                        className="ml-auto size-7"
                        onClick={async () => {
                          await change({ action: "cover", photoId: photo.id });
                        }}
                      >
                        <Camera />
                      </Button>
                    ) : (
                      <Badge variant="outline" title={photo.error || undefined}>
                        {photo.status === "UPLOADING"
                          ? "上传中"
                          : photo.status === "QUEUED"
                            ? "处理中"
                            : "处理失败"}
                      </Badge>
                    )}
                    {photo.status === "FAILED" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          try {
                            await json("/api/uploads", "POST", {
                              action: "retry",
                              photoId: photo.id,
                            });
                            await refresh();
                          } catch (error) {
                            toast.error(
                              error instanceof Error
                                ? error.message
                                : "重试失败",
                            );
                          }
                        }}
                      >
                        重试
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
          {photos.hasNextPage && (
            <div className="py-4 text-center">
              <Button
                variant="outline"
                disabled={photos.isFetchingNextPage}
                onClick={() => photos.fetchNextPage()}
              >
                加载更多照片
              </Button>
            </div>
          )}
        </>
      )}
      <Dialog
        open={!!photoPreview}
        onOpenChange={(open) => !open && setPhotoPreview(undefined)}
      >
        <DialogContent className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>{photoPreview?.filename}</DialogTitle>
          </DialogHeader>
          {photoPreview && (
            <Thumbnail
              photo={photoPreview}
              src={base + "/photos?photo=" + photoPreview.id + "&v=HD"}
            />
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={!!deleteText}
        onOpenChange={(open) => !open && setDeleteText("")}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除照片</AlertDialogTitle>
            <AlertDialogDescription>{deleteText}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void change(
                  {
                    action: "delete",
                    ids: checked,
                    confirmSelections: deleteText.startsWith("有 "),
                  },
                  true,
                );
              }}
            >
              <Check />
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
function Thumbnail({ photo, src }: { photo: PhotoItem; src?: string }) {
  const [attempt, setAttempt] = useState(0);
  const url = src || photo.thumb || "";
  // S3 and media routes authorize and deliver the optimized image.
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      alt={photo.filename}
      src={attempt ? url + (src ? "&" : "#") + "retry=1" : url}
      loading={src ? "eager" : "lazy"}
      className={
        src ? "max-h-[70svh] w-full object-contain" : "size-full object-contain"
      }
      onError={() => {
        if (!attempt) setAttempt(1);
      }}
    />
  );
}
