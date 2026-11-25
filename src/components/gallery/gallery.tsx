"use client";

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import {
  Aperture,
  CircleCheck,
  CircleX,
  Clock3,
  Download,
  Heart,
  ImageIcon,
  MessageSquare,
  Search,
  Star,
} from "lucide-react";
import {
  ColumnsPhotoAlbum,
  MasonryPhotoAlbum,
  RowsPhotoAlbum,
  type Photo,
} from "react-photo-album";
import Lightbox from "yet-another-react-lightbox";
import Counter from "yet-another-react-lightbox/plugins/counter";
import Fullscreen from "yet-another-react-lightbox/plugins/fullscreen";
import Thumbnails from "yet-another-react-lightbox/plugins/thumbnails";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import {
  filters,
  selectionLabels,
  type projectSettings,
} from "@/schemas/project";
import type { PhotoMark, SelectionPatch, Summary } from "@/schemas/selection";
import { useSelection } from "./use-selection";
import { Skeleton } from "@/components/ui/skeleton";
import "react-photo-album/rows.css";
import "react-photo-album/columns.css";
import "react-photo-album/masonry.css";
import "yet-another-react-lightbox/styles.css";
import "yet-another-react-lightbox/plugins/thumbnails.css";
import "yet-another-react-lightbox/plugins/counter.css";

type GalleryPhoto = {
  id: string;
  filename: string | null;
  width: number;
  height: number;
  thumb: string;
  recommended: boolean;
  selection: PhotoMark;
};
type GalleryPage = { items: GalleryPhoto[]; nextCursor: string | null };
type AlbumPhoto = Photo & { item: GalleryPhoto };
type Project = {
  name: string;
  client: string;
  studio: string;
  logoUrl: string | null;
  description: string;
  date: string;
  limit: number;
  extraAllowed: boolean;
  price: number;
  exact: boolean;
  settings: z.output<typeof projectSettings>;
};
type Filter = (typeof filters)[number][0];
type Layout = "rows" | "masonry" | "grid";
const actionDetails = [
  ["SELECTED", "精修", CircleCheck, "select"],
  ["favorite", "收藏", Heart, "favorite"],
  ["MAYBE", "待定", Clock3, "maybe"],
  ["REJECTED", "排除", CircleX, "reject"],
  ["note", "备注", MessageSquare, "note"],
] as const;
type Action = (typeof actionDetails)[number][0];

function RejectedBadge() {
  return (
    <span className="gallery-rejected-badge">
      <CircleX size={14} aria-hidden="true" />
      {selectionLabels.REJECTED}
    </span>
  );
}

export function Gallery({
  token,
  project,
  initial,
}: {
  token: string;
  project: Project;
  initial: Summary;
}) {
  const base = `/api/gallery/${token}`;
  const client = useQueryClient();
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState(
    project.settings.filename ? "name" : "upload",
  );
  const [hide, setHide] = useState(false);
  const [layout, setLayout] = useState<Layout>("grid");
  const [scale, setScale] = useState("medium");
  const [batch, setBatch] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [viewer, setViewer] = useState<{
    items: GalleryPhoto[];
    index: number;
  }>();
  const [note, setNote] = useState<{ item: GalleryPhoto; text: string }>();
  const [confirm, setConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const grid = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const q = useDeferredValue(search);
  const photos = useInfiniteQuery({
    queryKey: ["gallery-photos", token, q, filter, sort, hide],
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({
        q,
        filter,
        sort,
        hideRejected: hide ? "1" : "0",
      });
      if (pageParam) params.set("cursor", pageParam);
      return api<GalleryPage>(base + "/photos?" + params, { signal });
    },
    getNextPageParam: (page) => page.nextCursor,
    refetchInterval: 120_000,
  });
  const refresh = useCallback(
    async (changes?: SelectionPatch[]) => {
      const matches = { queryKey: ["gallery-photos", token] };
      if (!changes)
        return client.invalidateQueries({ ...matches, refetchType: "active" });
      const patches = new Map(
        changes.map(({ photoId, ...mark }) => [photoId, mark]),
      );
      const statusChanged = changes.some(
        (change) => change.status !== undefined,
      );
      client.setQueriesData<InfiniteData<GalleryPage>>(
        matches,
        (data) =>
          data && {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              items: page.items.map((item) => {
                const patch = patches.get(item.id);
                return patch
                  ? { ...item, selection: { ...item.selection, ...patch } }
                  : item;
              }),
            })),
          },
      );
      await client.invalidateQueries({ ...matches, refetchType: "none" });
      await client.refetchQueries({
        ...matches,
        type: "active",
        predicate: (query) => {
          const affectedFilter =
            query.queryKey[3] !== "all" && query.queryKey[3] !== "recommended";
          return (
            affectedFilter || (query.queryKey[5] === true && statusChanged)
          );
        },
      });
    },
    [client, token],
  );
  const { summary, state, error, pending, change, retry, submit } =
    useSelection(base, initial, refresh);
  const pages = photos.data?.pages || [];
  const items = pages.flatMap((page) => page.items);
  const latest = new Map(items.map((photo) => [photo.id, photo]));
  const mark = (item: GalleryPhoto): PhotoMark => ({
    ...(latest.get(item.id)?.selection || item.selection),
    ...pending[item.id],
  });
  const allowed = (action: Action) =>
    action === "SELECTED" ||
    (action === "favorite"
      ? project.settings.favorite
      : action === "MAYBE"
        ? project.settings.maybe
        : action === "REJECTED"
          ? project.settings.reject
          : project.settings.note);
  function apply(item: GalleryPhoto, action: Action | "UNDECIDED") {
    if (summary.locked || (action !== "UNDECIDED" && !allowed(action))) return;
    const current = mark(item);
    if (action === "note") {
      setNote({ item, text: current.note });
      return;
    }
    change([
      action === "favorite"
        ? { photoId: item.id, isFavorite: !current.isFavorite }
        : {
            photoId: item.id,
            status: current.status === action ? "UNDECIDED" : action,
          },
    ]);
  }
  const active = viewer?.items[viewer.index];
  useEffect(() => {
    if (!active || note || summary.locked) return;
    function onKey(event: KeyboardEvent) {
      if (
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.repeat ||
        (event.target instanceof HTMLElement &&
          !!event.target.closest("input,textarea,[contenteditable=true]"))
      )
        return;
      const key = {
        p: "SELECTED",
        u: "UNDECIDED",
        x: "REJECTED",
        f: "favorite",
        m: "MAYBE",
        n: "note",
      } as const;
      const action = key[event.key.toLowerCase() as keyof typeof key];
      if (action && active) {
        event.preventDefault();
        apply(active, action);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const update = () =>
      setOffset(element.getBoundingClientRect().top + window.scrollY);
    update();
    const observer = new ResizeObserver(update);
    if (element.parentElement) observer.observe(element.parentElement);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);
  const virtual = useWindowVirtualizer({
    count: pages.length,
    estimateSize: () => 2600,
    overscan: 1,
    scrollMargin: offset,
    getItemKey: (index) => pages[index]?.items[0]?.id ?? index,
  });

  const saveLabel = {
    saved: "已保存",
    saving: "保存中…",
    failed: "保存失败",
    conflict: "需要同步",
  }[state];
  const currency = (amount: number) =>
    new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency: "CNY",
    }).format(amount / 100);
  function toggleChecked(id: string) {
    setChecked((ids) =>
      ids.includes(id)
        ? ids.filter((value) => value !== id)
        : [...ids, id].slice(0, 150),
    );
  }
  function markMany(action: Exclude<Action, "note"> | "UNDECIDED") {
    if (summary.locked || !checked.length) return;
    change(
      checked.map((photoId) =>
        action === "favorite"
          ? { photoId, isFavorite: true }
          : { photoId, status: action },
      ),
    );
    setChecked([]);
  }
  function controls(item: GalleryPhoto) {
    const current = mark(item);
    return (
      <div className="gallery-actions" aria-label={item.filename || "照片操作"}>
        {batch && !summary.locked && (
          <Checkbox
            aria-label={`批量勾选 ${item.filename || "照片"}`}
            checked={checked.includes(item.id)}
            onCheckedChange={() => toggleChecked(item.id)}
          />
        )}
        {item.recommended && (
          <span
            className="gallery-recommend"
            title="摄影师推荐"
            aria-label="摄影师推荐"
          >
            <Star size={15} />
          </span>
        )}
        {actionDetails
          .filter(([action]) => allowed(action))
          .map(([action, label, Icon, color]) => {
            const pressed =
              action === "favorite"
                ? current.isFavorite
                : action === "note"
                  ? !!current.note
                  : current.status === action;
            return (
              <Button
                key={action}
                type="button"
                size="icon"
                variant="ghost"
                className={`mark-button mark-${color}`}
                aria-pressed={pressed}
                disabled={summary.locked && !(action === "note" && pressed)}
                aria-label={`${label}${item.filename ? " " + item.filename : ""}`}
                title={label}
                onClick={() =>
                  action === "note" && summary.locked
                    ? setNote({ item, text: current.note })
                    : apply(item, action)
                }
              >
                <Icon
                  fill={
                    pressed && action === "favorite" ? "currentColor" : "none"
                  }
                />
              </Button>
            );
          })}
      </div>
    );
  }
  function renderAlbum(page: GalleryPage) {
    const images: AlbumPhoto[] = page.items.map((item) => ({
      key: item.id,
      width: item.width,
      height: item.height,
      src: item.thumb,
      alt: item.filename || "相册照片",
      item,
    }));
    const extras = (_: unknown, context: { photo: AlbumPhoto }) => {
      const item = context.photo.item;
      return (
        <div className="gallery-photo-meta">
          {project.settings.filename && (
            <span
              className="gallery-filename"
              title={item.filename || undefined}
            >
              {item.filename}
            </span>
          )}
          {controls(item)}
        </div>
      );
    };
    const shared = {
      photos: images,
      spacing: 8,
      componentsProps: {
        wrapper: ({ photo }: { photo: AlbumPhoto }) => ({
          className: `gallery-photo-${mark(photo.item).status.toLowerCase()}`,
        }),
        image: ({ photo }: { photo: AlbumPhoto }) => ({
          loading: "lazy" as const,
          onError: (event: React.SyntheticEvent<HTMLImageElement>) => {
            if (event.currentTarget.dataset.retried) return;
            event.currentTarget.dataset.retried = "1";
            event.currentTarget.src = `${base}/photos?photo=${photo.item.id}&v=THUMB`;
          },
        }),
      },
      render: {
        extras,
        image: (
          props: React.ComponentPropsWithRef<"img">,
          { photo }: { photo: AlbumPhoto },
        ) => (
          <button
            type="button"
            className="gallery-open-photo"
            aria-label={"查看 " + (photo.item.filename || "照片")}
            onClick={() => {
              setViewer({
                items,
                index: items.findIndex((item) => photo.item.id === item.id),
              });
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- The album provides resized, authorized image URLs. */}
            <img {...props} alt={photo.item.filename || "相册照片"} />
            {mark(photo.item).status === "REJECTED" && <RejectedBadge />}
          </button>
        ),
      },
    };
    const columns = (width: number) =>
      width < 600 ? 2 : scale === "large" ? 3 : scale === "small" ? 6 : 4;
    if (layout === "rows")
      return (
        <RowsPhotoAlbum
          {...shared}
          targetRowHeight={(width) =>
            width < 550
              ? 138
              : scale === "large"
                ? 260
                : scale === "small"
                  ? 140
                  : 196
          }
        />
      );
    if (layout === "masonry")
      return <MasonryPhotoAlbum {...shared} columns={columns} />;
    return <ColumnsPhotoAlbum {...shared} columns={columns} />;
  }
  const category = filters
    .filter(([key]) => key !== "favorite" || project.settings.favorite)
    .filter(([key]) => key !== "maybe" || project.settings.maybe)
    .filter(([key]) => key !== "rejected" || project.settings.reject)
    .filter(([key]) => key !== "notes" || project.settings.note);
  return (
    <>
      <header className="gallery-header">
        <div className="gallery-inner">
          <div className="gallery-heading">
            <div className="gallery-studio">
              {project.logoUrl ? (
                <StudioLogo src={project.logoUrl} />
              ) : (
                <Aperture size={19} />
              )}
              {project.studio}
            </div>
            <h1>{project.name}</h1>
            <p>
              {project.client}
              {project.date !== "—" && ` · ${project.date}`}
            </p>
          </div>
          <div className="gallery-tools">
            {project.settings.filename && (
              <label className="relative">
                <Search className="absolute left-2.5 top-2.5" size={15} />
                <Input
                  className="pl-8"
                  aria-label="搜索文件名"
                  placeholder="搜索文件名"
                  value={search}
                  maxLength={240}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
            )}
            <Select value={sort} onValueChange={setSort}>
              <SelectTrigger aria-label="相册排序">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {project.settings.filename && (
                  <SelectItem value="name">文件名</SelectItem>
                )}
                <SelectItem value="capture">拍摄时间</SelectItem>
                <SelectItem value="upload">上传时间</SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={layout}
              onValueChange={(v) => setLayout(v as Layout)}
            >
              <SelectTrigger aria-label="照片排列">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="grid">网格</SelectItem>
                <SelectItem value="rows">等高</SelectItem>
                <SelectItem value="masonry">瀑布流</SelectItem>
              </SelectContent>
            </Select>
            <Select value={scale} onValueChange={setScale}>
              <SelectTrigger aria-label="缩略图尺寸">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="small">小图</SelectItem>
                <SelectItem value="medium">中图</SelectItem>
                <SelectItem value="large">大图</SelectItem>
              </SelectContent>
            </Select>
            {!summary.locked && (
              <Button
                variant={batch ? "secondary" : "outline"}
                onClick={() => {
                  setBatch(!batch);
                  setChecked([]);
                }}
              >
                {batch ? "退出批量" : "批量标记"}
              </Button>
            )}
          </div>
        </div>
      </header>
      <div className="gallery-inner pb-28">
        <div className="gallery-filters">
          <Tabs
            value={filter}
            onValueChange={(value) => {
              setFilter(value as Filter);
              window.scrollTo({ top: 0 });
            }}
          >
            <TabsList aria-label="照片分类">
              {category.map(([key, label]) => (
                <TabsTrigger key={key} value={key} data-filter={key}>
                  {label}{" "}
                  <span className="tab-count">{summary.counts[key]}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {project.settings.reject && (
            <label className="flex shrink-0 items-center gap-2 text-xs">
              <Checkbox
                checked={hide}
                onCheckedChange={(value) => setHide(!!value)}
              />{" "}
              隐藏已排除
            </label>
          )}
        </div>
        {batch && (
          <div className="gallery-batch">
            <strong>已勾选 {checked.length} / 150</strong>
            {actionDetails
              .filter(([action]) => action !== "note" && allowed(action))
              .map(
                ([action, label]) =>
                  action !== "note" && (
                    <Button
                      size="sm"
                      key={action}
                      variant="outline"
                      disabled={!checked.length}
                      onClick={() => markMany(action)}
                    >
                      {label}
                    </Button>
                  ),
              )}
            <Button
              size="sm"
              variant="outline"
              disabled={!checked.length}
              onClick={() => markMany("UNDECIDED")}
            >
              清除状态
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setChecked([])}>
              取消勾选
            </Button>
          </div>
        )}
        <div ref={grid}>
          {photos.isPending ? (
            <div
              aria-busy="true"
              aria-label="正在加载照片"
              className="grid grid-cols-2 gap-2 sm:grid-cols-4"
            >
              {Array.from({ length: 8 }, (_, index) => (
                <Skeleton key={index} className="aspect-[4/3]" />
              ))}
            </div>
          ) : photos.isError ? (
            <div className="gallery-empty">
              照片加载失败{" "}
              <Button variant="outline" onClick={() => photos.refetch()}>
                重试
              </Button>
            </div>
          ) : !items.length ? (
            <div className="gallery-empty">
              <ImageIcon size={30} />
              此分类暂无照片
            </div>
          ) : pages.length <= 2 ? (
            pages.map((page) => (
              <div className="gallery-segment" key={page.items[0]?.id}>
                {renderAlbum(page)}
              </div>
            ))
          ) : (
            <div
              style={{ height: virtual.getTotalSize(), position: "relative" }}
            >
              {virtual.getVirtualItems().map((block) => (
                <div
                  className="gallery-segment"
                  key={block.key}
                  data-index={block.index}
                  ref={virtual.measureElement}
                  style={{
                    position: "absolute",
                    inset: "0 0 auto",
                    transform: `translateY(${block.start - offset}px)`,
                  }}
                >
                  {renderAlbum(pages[block.index])}
                </div>
              ))}
            </div>
          )}
        </div>
        {photos.hasNextPage && (
          <div className="py-5 text-center">
            <Button
              variant="outline"
              disabled={photos.isFetchingNextPage}
              onClick={() => photos.fetchNextPage()}
            >
              {photos.isFetchingNextPage ? "加载中…" : "加载更多照片"}
            </Button>
          </div>
        )}
      </div>
      <footer className="gallery-footer">
        <div className="gallery-inner">
          <div className="gallery-progress">
            <strong>
              已选精修{" "}
              <span>
                {summary.counts.selected} / {project.limit}
              </span>
            </strong>
            <div className="gallery-progress-secondary">
              {project.settings.favorite && (
                <span>收藏 {summary.counts.favorite}</span>
              )}
              {project.settings.maybe && (
                <span>待定 {summary.counts.maybe}</span>
              )}
              {project.extraAllowed && (
                <span>
                  超额 {summary.extra} · {currency(summary.fee)}
                </span>
              )}
            </div>
          </div>
          <div className="gallery-submit">
            <span
              role="status"
              className={
                state === "saved"
                  ? "text-zinc-400"
                  : state === "saving"
                    ? "text-zinc-300"
                    : "text-red-300"
              }
            >
              {saveLabel}
            </span>
            {(state === "failed" || state === "conflict") && (
              <Button size="sm" variant="outline" onClick={() => void retry()}>
                {state === "conflict" ? "同步并重试" : "重试保存"}
              </Button>
            )}
            <Button
              disabled={
                summary.locked ||
                Object.keys(pending).length > 0 ||
                state === "saving"
              }
              onClick={() => {
                setSubmitError("");
                setConfirm(true);
              }}
            >
              {summary.submittedAt
                ? "已提交"
                : summary.locked
                  ? "选片已结束"
                  : "提交选片"}
            </Button>
          </div>
          {error && (
            <p className="col-span-full text-xs text-red-300" role="alert">
              {error}
            </p>
          )}
        </div>
      </footer>
      {viewer && (
        <Lightbox
          open={!note}
          close={() => setViewer(undefined)}
          index={viewer.index}
          slides={viewer.items.map((item) => ({
            src: `${base}/photos?photo=${item.id}&v=HD`,
            thumbnail: item.thumb,
            alt: item.filename || "相册照片",
          }))}
          on={{
            view: ({ index }) =>
              setViewer((previous) =>
                previous?.index === index
                  ? previous
                  : previous
                    ? { ...previous, index }
                    : undefined,
              ),
          }}
          plugins={[Zoom, Thumbnails, Fullscreen, Counter]}
          zoom={{ scrollToZoom: true, maxZoomPixelRatio: 2.5 }}
          carousel={{ preload: 1 }}
          render={{
            controls: () =>
              active && mark(active).status === "REJECTED" ? (
                <div className="gallery-rejected-viewer">
                  <RejectedBadge />
                </div>
              ) : null,
          }}
          toolbar={{
            buttons: [
              active && (
                <div className="lightbox-marks" key="marks">
                  {controls(active)}
                  {project.settings.download && (
                    <a
                      aria-label="下载预览"
                      className="p-2"
                      href={`${base}/photos?photo=${active.id}&v=HD&download=1`}
                    >
                      <Download size={18} />
                    </a>
                  )}
                </div>
              ),
              "close",
            ],
          }}
          labels={{
            Close: "关闭大图",
            Previous: "上一张",
            Next: "下一张",
            "Zoom in": "放大",
            "Zoom out": "缩小",
            "Enter Fullscreen": "全屏",
            "Exit Fullscreen": "退出全屏",
          }}
        />
      )}
      <Dialog
        open={!!note}
        onOpenChange={(open) => !open && setNote(undefined)}
      >
        <DialogContent className="gallery-theme">
          <DialogHeader>
            <DialogTitle>照片备注</DialogTitle>
            <DialogDescription>
              {note?.item.filename || "为整张照片记录精修要求。"}
            </DialogDescription>
          </DialogHeader>
          {note && (
            <form
              className="grid gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                change([{ photoId: note.item.id, note: note.text }]);
                setNote(undefined);
              }}
            >
              <Textarea
                aria-label="照片备注"
                autoFocus
                maxLength={1000}
                rows={5}
                readOnly={summary.locked}
                value={note.text}
                onChange={(e) => setNote({ ...note, text: e.target.value })}
              />
              <div className="flex items-center justify-between gap-2">
                <span className="muted text-xs">{note.text.length} / 1000</span>
                {!summary.locked && (
                  <div className="flex gap-2">
                    {!!mark(note.item).note && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          change([{ photoId: note.item.id, note: "" }]);
                          setNote(undefined);
                        }}
                      >
                        删除备注
                      </Button>
                    )}
                    <Button type="submit">保存备注</Button>
                  </div>
                )}
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent className="gallery-theme">
          <AlertDialogHeader>
            <AlertDialogTitle>确认提交选片？</AlertDialogTitle>
            <AlertDialogDescription>
              确认后，已选精修照片会进入摄影师的修图任务。如需调整，请联系摄影师重新开放。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-1 text-sm">
            <p>
              精修 {summary.counts.selected} / {project.limit} 张
            </p>
            <p>
              超额 {summary.extra} 张 · 预计附加费用 {currency(summary.fee)}
            </p>
            <p>
              有备注 {summary.counts.notes} 张 · 待定 {summary.counts.maybe} 张
            </p>
            {project.exact && summary.counts.selected < project.limit && (
              <p className="text-amber-300">此项目要求选满精修额度。</p>
            )}
            {submitError && (
              <p className="text-red-300" role="alert">
                {submitError}
              </p>
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>
              返回选片
            </AlertDialogCancel>
            <Button
              disabled={submitting}
              onClick={async () => {
                setSubmitting(true);
                setSubmitError("");
                try {
                  await submit();
                  setConfirm(false);
                } catch (error) {
                  setSubmitError(
                    error instanceof Error ? error.message : "提交失败",
                  );
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              {submitting ? "正在提交…" : "确认提交"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
function StudioLogo({ src }: { src: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img alt="" src={src} />;
}
