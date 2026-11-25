"use client";
import { useDeferredValue, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { Copy, Download, ImageIcon, LayoutGrid, List } from "lucide-react";
import Lightbox from "yet-another-react-lightbox";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import { toast } from "sonner";
import { api, json } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { useTimeZone } from "@/components/layout/time-zone";
import { filters, selectionLabels } from "@/schemas/project";
import type { SnapshotRow } from "@/schemas/selection";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import "yet-another-react-lightbox/styles.css";

const retouch = { PENDING: "待精修", IN_PROGRESS: "精修中", DONE: "已精修" };
type Result = SnapshotRow & {
  thumbnail: string | null;
  statusRetouch: keyof typeof retouch | null;
  submittedAt: string | null;
};
type Metadata = {
  submissions: {
    id: string;
    selectionSessionId: string;
    version: number;
    submittedAt: string;
    selectionSession: { clientName: string };
  }[];
  sessions: { id: string; clientName: string; status: string }[];
  jobs: {
    id: string;
    type: string;
    status: "QUEUED" | "READY" | "FAILED";
    error: string | null;
  }[];
};
type List = { items: Result[]; total: number; filenameList?: string[] };
const formats = [
  ["txt", "TXT（每行一个文件名）"],
  ["comma", "TXT（逗号分隔）"],
  ["stem", "TXT（去除扩展名）"],
  ["csv", "CSV"],
  ["xlsx", "Excel 工作簿"],
] as const;
const zipFormats = [
  ["ORIGINALS", "已选上传文件"],
  ["PREVIEWS", "已选预览照片"],
  ["SHEET", "选片结果表格"],
  ["PACKAGE", "完整修图任务包"],
] as const;
const column = createColumnHelper<Result>();
const columns = [
  column.accessor("filename", { header: "原始文件名" }),
  column.accessor("group", {
    header: "分组",
    cell: (c) => c.getValue() || "—",
  }),
  column.accessor("status", {
    header: "选片状态",
    cell: (c) => selectionLabels[c.getValue()],
  }),
  column.accessor("isFavorite", {
    header: "收藏",
    cell: (c) => (c.getValue() ? "是" : "—"),
  }),
  column.accessor("note", {
    header: "客户备注",
    cell: (c) => (
      <span className="block max-w-64 truncate" title={c.getValue()}>
        {c.getValue() || "—"}
      </span>
    ),
  }),
  column.accessor("submittedAt", { header: "提交时间", cell: SubmittedAt }),
  column.accessor("statusRetouch", {
    header: "修图状态",
    cell: (c) => {
      const status = c.getValue();
      return status ? retouch[status] : "—";
    },
  }),
];

export function Results({ projectId }: { projectId: string }) {
  const timeZone = useTimeZone();
  const endpoint = `/api/projects/${projectId}/results`;
  const metadata = useQuery({
    queryKey: ["results-meta", projectId],
    queryFn: () => api<Metadata>(endpoint),
    refetchInterval: (query) =>
      query.state.data?.jobs.some((job) => job.status === "QUEUED")
        ? 2000
        : 25000,
  });
  const [source, setSource] = useState("");
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [view, setView] = useState("table");
  const [viewer, setViewer] = useState<number>();
  const [busy, setBusy] = useState(false);
  const q = useDeferredValue(search);
  const value =
    source ||
    (metadata.data?.submissions[0]
      ? "s:" + metadata.data.submissions[0].id
      : metadata.data?.sessions[0]
        ? "l:" + metadata.data.sessions[0].id
        : "");
  const [kind, id] = value.split(":");
  const submissionId = kind === "s" ? id : undefined;
  const results = useQuery({
    enabled: !!id,
    queryKey: ["results-list", projectId, value, filter, q, page],
    queryFn: () =>
      api<List>(
        endpoint +
          "?" +
          new URLSearchParams({
            [submissionId ? "submission" : "session"]: id,
            filter,
            q,
            page: String(page),
          }),
      ),
    refetchInterval: submissionId ? false : 12000,
  });
  const items = results.data?.items || [];
  async function start(action: "zip" | "tasks", type?: string) {
    setBusy(true);
    try {
      if (action === "zip") {
        await json("/api/exports", "POST", { projectId, submissionId, type });
        await metadata.refetch();
      } else {
        const { count } = await json<{ count: number }>(
          `/api/projects/${projectId}/retouch`,
          "POST",
          {
            submissionId,
          },
        );
        toast.success(
          count ? `已补建 ${count} 项修图任务` : "该提交的修图任务已存在",
        );
        await results.refetch();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "请求失败");
    } finally {
      setBusy(false);
    }
  }
  const href = (format: string) =>
    "/api/exports?" +
    new URLSearchParams({
      projectId,
      submissionId: submissionId || "",
      format,
    });
  if (metadata.isPending)
    return <div className="surface empty">正在加载客户选片…</div>;
  if (metadata.isError)
    return (
      <div className="surface empty">
        无法加载客户选片
        <Button variant="outline" onClick={() => metadata.refetch()}>
          重试
        </Button>
      </div>
    );
  if (!value)
    return (
      <div className="surface empty">
        <strong>暂无客户选片</strong>
        <p>创建分享链接后可查看对应客户的实时选片。</p>
      </div>
    );
  const shown = items[viewer ?? -1];
  return (
    <section className="grid grid-cols-1 gap-3">
      <div className="surface flex flex-wrap items-center gap-2 p-3">
        <Select
          value={value}
          onValueChange={(next) => {
            setSource(next);
            setPage(1);
          }}
        >
          <SelectTrigger
            aria-label="选片版本"
            className="max-w-full *:data-[slot=select-value]:truncate *:data-[slot=select-value]:block"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {metadata.data.submissions.map((s) => (
              <SelectItem key={s.id} value={"s:" + s.id}>
                {s.selectionSession.clientName} · 提交 v{s.version} ·{" "}
                {formatDate(s.submittedAt, timeZone, true)}
              </SelectItem>
            ))}
            {metadata.data.sessions.map((s) => (
              <SelectItem key={s.id} value={"l:" + s.id}>
                {s.clientName} · 当前选片
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={filter}
          onValueChange={(next) => {
            setFilter(next);
            setPage(1);
          }}
        >
          <SelectTrigger aria-label="结果筛选">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {filters
              .filter(([key]) => key !== "recommended")
              .map(([key, label]) => (
                <SelectItem key={key} value={key}>
                  {label === "我的收藏" ? "客户收藏" : label}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
        <Input
          aria-label="搜索结果文件名"
          placeholder="搜索文件名"
          className="min-w-32 flex-1"
          value={search}
          maxLength={240}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <Button
          size="icon"
          variant={view === "table" ? "secondary" : "ghost"}
          aria-label="表格视图"
          onClick={() => setView("table")}
        >
          <List />
        </Button>
        <Button
          size="icon"
          variant={view === "grid" ? "secondary" : "ghost"}
          aria-label="照片网格"
          onClick={() => setView("grid")}
        >
          <LayoutGrid />
        </Button>
        {!!results.data?.filenameList?.length && (
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  results.data!.filenameList!.join("\n"),
                );
                toast.success("已复制文件名");
              } catch {
                toast.error("无法访问剪贴板，请下载 TXT");
              }
            }}
          >
            <Copy /> 复制已选文件名
          </Button>
        )}
        {!!submissionId && (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" disabled={busy}>
                  <Download /> 导出选片
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>下载选片结果</DropdownMenuLabel>
                {formats.map(([format, label]) => (
                  <DropdownMenuItem key={format} asChild>
                    <a href={href(format)}>{label}</a>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuLabel>生成 ZIP</DropdownMenuLabel>
                {zipFormats.map(([type, label]) => (
                  <DropdownMenuItem
                    key={type}
                    onSelect={() => start("zip", type)}
                  >
                    {label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => start("tasks")}
            >
              补建修图任务
            </Button>
          </>
        )}
      </div>
      {results.isLoading ? (
        <div className="surface empty">正在读取照片…</div>
      ) : results.isError ? (
        <div className="surface empty">
          无法读取结果
          <Button variant="outline" onClick={() => results.refetch()}>
            重试
          </Button>
        </div>
      ) : !items.length ? (
        <div className="surface empty">暂无符合筛选条件的照片</div>
      ) : view === "table" ? (
        <ResultTable data={items} preview={setViewer} />
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {items.map((row, index) => (
            <article className="surface overflow-hidden" key={row.photoId}>
              <ResultImage
                row={row}
                onClick={() => setViewer(index)}
                className="aspect-[4/3] w-full"
              />
              <div className="p-2 text-xs">
                <strong className="block truncate">{row.filename}</strong>
                <p className="muted">
                  {selectionLabels[row.status]}
                  {row.isFavorite ? " · 收藏" : ""}
                </p>
                {row.note && (
                  <p className="mt-1 whitespace-pre-wrap break-words">
                    {row.note}
                  </p>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      {!!results.data && results.data.total > 60 && (
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            上一页
          </Button>
          <span className="self-center text-sm">
            {page} / {Math.ceil(results.data.total / 60)}
          </span>
          <Button
            variant="outline"
            disabled={page * 60 >= results.data.total}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
      {!!metadata.data.jobs.length && (
        <div className="surface divide-y">
          <h3 className="p-3 text-sm font-semibold">导出任务</h3>
          {metadata.data.jobs.map((job) => (
            <div
              className="flex items-center justify-between gap-2 p-3 text-sm"
              key={job.id}
            >
              <span>{zipFormats.find(([type]) => type === job.type)?.[1]}</span>
              {job.status === "READY" ? (
                <a
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                  href={`/api/jobs/${job.id}?download=1`}
                >
                  下载 ZIP
                </a>
              ) : (
                <span className="muted">
                  {job.status === "QUEUED"
                    ? "正在打包…"
                    : job.error || "打包失败"}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {shown && (
        <Lightbox
          open
          close={() => setViewer(undefined)}
          index={viewer}
          slides={items.map((row) => ({
            src: row.thumbnail
              ? `/api/projects/${projectId}/photos?photo=${row.photoId}&v=HD`
              : "/unavailable.svg",
            alt: row.filename,
          }))}
          on={{ view: ({ index }) => setViewer(index) }}
          carousel={{ preload: 1 }}
          plugins={[Zoom]}
          render={{
            controls: () => (
              <p className="pointer-events-none absolute inset-x-0 bottom-5 mx-auto w-fit max-w-4/5 bg-black/80 px-4 py-2 text-sm text-white">
                {shown.filename}
                {shown.note && " · " + shown.note}
              </p>
            ),
          }}
        />
      )}
    </section>
  );
}

function SubmittedAt({ getValue }: { getValue: () => string | null }) {
  return formatDate(getValue(), useTimeZone(), true);
}

function ResultTable({
  data,
  preview,
}: {
  data: Result[];
  preview: (index: number) => void;
}) {
  // TanStack Table maintains its own mutable state inside this leaf component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });
  return (
    <div className="surface">
      <Table>
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              <TableHead>照片</TableHead>
              {group.headers.map((header) => (
                <TableHead key={header.id}>
                  {flexRender(
                    header.column.columnDef.header,
                    header.getContext(),
                  )}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell>
                <ResultImage
                  row={row.original}
                  onClick={() => preview(row.index)}
                  className="h-12 w-16"
                />
              </TableCell>
              {row.getVisibleCells().map((cell) => (
                <TableCell key={cell.id}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
function ResultImage({
  row,
  className,
  onClick,
}: {
  row: Result;
  className: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!row.thumbnail}
      aria-label={`查看 ${row.filename}`}
      className={`grid place-items-center overflow-hidden bg-muted ${className}`}
    >
      {row.thumbnail ? (
        // eslint-disable-next-line @next/next/no-img-element -- Uses authorized S3 thumbnails.
        <img
          src={row.thumbnail}
          alt=""
          loading="lazy"
          className="size-full object-contain"
        />
      ) : (
        <ImageIcon size={18} />
      )}
    </button>
  );
}
