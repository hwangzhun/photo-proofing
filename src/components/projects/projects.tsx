"use client";

import Link from "next/link";
import { formatDate } from "@/lib/dates";
import { useTimeZone } from "@/components/layout/time-zone";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  FolderOpen,
  ImageIcon,
  LayoutGrid,
  List,
  Plus,
  Search,
} from "lucide-react";
import { useDeferredValue, useState } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ProjectForm } from "./project-form";
import { statusLabel } from "@/schemas/project";

type Project = {
  id: string;
  name: string;
  clientName: string;
  shootDate: string | null;
  updatedAt: string;
  cover: string | null;
  status: keyof typeof statusLabel;
  selected: number;
  selectionLimit: number;
  _count: { photos: number };
};

export function Projects({ showCreate }: { showCreate: boolean }) {
  const timeZone = useTimeZone();
  const router = useRouter();
  const [open, setOpen] = useState(showCreate);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("recent");
  const [page, setPage] = useState(1);
  const [view, setView] = useState<"cards" | "table">("cards");
  const query = useDeferredValue(q);
  const data = useQuery({
    queryKey: ["projects", query, status, sort, page],
    queryFn: () => {
      const params = new URLSearchParams({
        q: query,
        sort,
        page: String(page),
      });
      if (status !== "all") params.set("status", status);
      return api<{ projects: Project[]; total: number }>(
        "/api/projects?" + params,
      );
    },
  });
  const projects = data.data?.projects || [];
  return (
    <>
      <div className="page-title">
        <div>
          <h1>项目管理</h1>
          <p>管理相册、客户链接及选片进度。</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button>
              <Plus /> 新建项目
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>新建项目</DialogTitle>
            </DialogHeader>
            <ProjectForm
              onSaved={(id) => {
                setOpen(false);
                router.push(`/projects/${id}`);
              }}
            />
          </DialogContent>
        </Dialog>
      </div>
      <div className="surface mb-4 flex flex-wrap items-center gap-2 p-2.5">
        <label className="relative min-w-36 flex-1">
          <Search className="muted absolute left-2.5 top-2.5" size={15} />
          <Input
            className="pl-8"
            aria-label="搜索项目"
            placeholder="搜索项目或客户"
            maxLength={120}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </label>
        <Select
          value={status}
          onValueChange={(value) => {
            setStatus(value);
            setPage(1);
          }}
        >
          <SelectTrigger aria-label="项目状态">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            {Object.entries(statusLabel).map(([key, label]) => (
              <SelectItem value={key} key={key}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={sort}
          onValueChange={(value) => {
            setSort(value);
            setPage(1);
          }}
        >
          <SelectTrigger aria-label="排序">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="recent">最近更新</SelectItem>
            <SelectItem value="shoot">拍摄日期</SelectItem>
            <SelectItem value="old">最早更新</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex gap-1">
          <Button
            aria-label="卡片视图"
            aria-pressed={view === "cards"}
            size="icon"
            variant={view === "cards" ? "secondary" : "ghost"}
            onClick={() => setView("cards")}
          >
            <LayoutGrid />
          </Button>
          <Button
            aria-label="表格视图"
            aria-pressed={view === "table"}
            size="icon"
            variant={view === "table" ? "secondary" : "ghost"}
            onClick={() => setView("table")}
          >
            <List />
          </Button>
        </div>
      </div>
      {data.isPending ? (
        <Skeleton className="h-44 w-full" />
      ) : data.isError ? (
        <div className="surface empty">
          <strong>项目加载失败</strong>
          <Button variant="outline" onClick={() => data.refetch()}>
            重试
          </Button>
        </div>
      ) : !projects.length ? (
        <div className="surface empty">
          <FolderOpen size={32} />
          <strong>
            {q || status !== "all" ? "没有符合条件的项目" : "还没有项目"}
          </strong>
          {!q && status === "all" && (
            <Button variant="outline" onClick={() => setOpen(true)}>
              创建项目
            </Button>
          )}
        </div>
      ) : view === "cards" ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {projects.map((project) => (
            <Link
              key={project.id}
              href={`/projects/${project.id}`}
              className="surface group overflow-hidden hover:border-foreground/25"
            >
              <div className="relative grid aspect-[2.2] place-items-center overflow-hidden bg-muted">
                {project.cover ? (
                  <PhotoImage src={project.cover} />
                ) : (
                  <ImageIcon size={29} className="muted" />
                )}
                <Badge className="absolute right-3 top-3" variant="secondary">
                  {statusLabel[project.status]}
                </Badge>
              </div>
              <div className="grid gap-2 p-4">
                <h2 className="truncate font-semibold">{project.name}</h2>
                <p className="muted truncate text-xs">
                  {project.clientName} · {formatDate(project.shootDate, "UTC")}
                </p>
                <div className="muted mt-1 flex flex-wrap justify-between gap-2 border-t pt-3 text-xs">
                  <span>
                    {project._count.photos} 张 · 精修 {project.selected} /{" "}
                    {project.selectionLimit}
                  </span>
                  <span>更新于 {formatDate(project.updatedAt, timeZone)}</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      ) : (
        <div className="surface">
          <Table>
            <TableHeader>
              <TableRow>
                {[
                  "项目名称",
                  "客户",
                  "拍摄日期",
                  "照片",
                  "精修",
                  "状态",
                  "更新",
                ].map((title) => (
                  <TableHead key={title}>{title}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {projects.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <Link
                      className="font-medium hover:underline"
                      href={`/projects/${p.id}`}
                    >
                      {p.name}
                    </Link>
                  </TableCell>
                  <TableCell>{p.clientName}</TableCell>
                  <TableCell>{formatDate(p.shootDate, "UTC")}</TableCell>
                  <TableCell>{p._count.photos}</TableCell>
                  <TableCell>
                    {p.selected} / {p.selectionLimit}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{statusLabel[p.status]}</Badge>
                  </TableCell>
                  <TableCell>{formatDate(p.updatedAt, timeZone)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {(data.data?.total || 0) > 24 && (
        <div className="mt-4 flex items-center justify-end gap-3 text-sm">
          <Button
            disabled={page <= 1}
            variant="outline"
            onClick={() => setPage(page - 1)}
          >
            上一页
          </Button>
          <span>
            {page} / {Math.ceil((data.data?.total || 0) / 24)}
          </span>
          <Button
            variant="outline"
            disabled={page * 24 >= (data.data?.total || 0)}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </>
  );
}

function PhotoImage({ src }: { src: string }) {
  // S3 URLs are already short-lived, resized derivatives.
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      alt=""
      src={src}
      loading="lazy"
      className="absolute inset-0 size-full object-cover"
    />
  );
}
