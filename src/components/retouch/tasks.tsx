"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, json } from "@/lib/api";
import { taskLabels, taskStatuses } from "@/schemas/retouch";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

type Task = {
  id: string;
  projectId: string;
  project: string;
  filename: string;
  status: keyof typeof taskLabels;
  note: string;
  internalNote: string;
};
export function Tasks({ projectId }: { projectId?: string }) {
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [checked, setChecked] = useState<string[]>([]);
  const [note, setNote] = useState<{
    id: string;
    filename: string;
    text: string;
  }>();
  const [saving, setSaving] = useState(false);
  const router = useRouter();
  const endpoint = projectId
    ? `/api/projects/${projectId}/retouch`
    : "/api/retouch";
  const query = useQuery({
    queryKey: ["retouch", projectId, status, page],
    queryFn: () =>
      api<{
        total: number;
        counts: Partial<Record<keyof typeof taskLabels, number>>;
        items: Task[];
      }>(
        endpoint +
          "?" +
          new URLSearchParams({
            page: String(page),
            ...(status === "all" ? {} : { status }),
          }),
      ),
  });
  async function update(data: object) {
    setSaving(true);
    try {
      await json(endpoint, "PATCH", data);
      setChecked([]);
      setNote(undefined);
      await query.refetch();
      if (projectId) router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "修图任务更新失败");
    } finally {
      setSaving(false);
    }
  }
  const items = query.data?.items || [];
  function selectStatus(
    value: string,
    ariaLabel: string,
    onChange: (value: string) => void,
    placeholder?: string,
  ) {
    return (
      <Select value={value} onValueChange={onChange} disabled={saving}>
        <SelectTrigger aria-label={ariaLabel}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {ariaLabel === "修图状态筛选" && (
            <SelectItem value="all">全部状态</SelectItem>
          )}
          {taskStatuses.map((key) => (
            <SelectItem key={key} value={key}>
              {taskLabels[key]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  return (
    <section className="surface">
      <div className="flex flex-wrap items-center gap-3 border-b p-3">
        {selectStatus(status, "修图状态筛选", (value) => {
          setStatus(value);
          setPage(1);
          setChecked([]);
        })}
        <strong className="text-sm">
          已精修 {query.data?.counts.DONE || 0} /{" "}
          {Object.values(query.data?.counts || {}).reduce(
            (sum, count) => sum + count,
            0,
          )}
        </strong>
        {!!checked.length && (
          <>
            {selectStatus(
              "",
              "批量修改修图状态",
              (value) => void update({ ids: checked, status: value }),
              "批量改状态",
            )}
            <span className="muted text-xs">已勾选 {checked.length} 张</span>
          </>
        )}
      </div>
      {query.isPending ? (
        <div className="empty">正在加载修图任务…</div>
      ) : query.isError ? (
        <div className="empty">
          修图任务加载失败<Button onClick={() => query.refetch()}>重试</Button>
        </div>
      ) : !items.length ? (
        <div className="empty">
          <strong>暂无修图任务</strong>
          <p>客户确认提交后，已选精修照片会自动出现在这里。</p>
          <p>旧提交可在对应项目的「客户选片」里补建修图任务。</p>
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                <Checkbox
                  aria-label="勾选当前任务"
                  checked={items.every((item) => checked.includes(item.id))}
                  onCheckedChange={(value) =>
                    setChecked(value ? items.map((item) => item.id) : [])
                  }
                />
              </TableHead>
              <TableHead>文件名</TableHead>
              {!projectId && <TableHead>项目</TableHead>}
              <TableHead>客户备注</TableHead>
              <TableHead>修图状态</TableHead>
              <TableHead>内部备注</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((task) => (
              <TableRow key={task.id}>
                <TableCell>
                  <Checkbox
                    aria-label={`勾选 ${task.filename}`}
                    checked={checked.includes(task.id)}
                    onCheckedChange={(value) =>
                      setChecked((current) =>
                        value
                          ? [...current, task.id]
                          : current.filter((id) => id !== task.id),
                      )
                    }
                  />
                </TableCell>
                <TableCell className="font-medium">{task.filename}</TableCell>
                {!projectId && (
                  <TableCell>
                    <Link
                      className="hover:underline"
                      href={`/projects/${task.projectId}?tab=retouch`}
                    >
                      {task.project}
                    </Link>
                  </TableCell>
                )}
                <TableCell>
                  <span className="block max-w-56 truncate" title={task.note}>
                    {task.note || "—"}
                  </span>
                </TableCell>
                <TableCell>
                  {selectStatus(
                    task.status,
                    `${task.filename} 修图状态`,
                    (value) => void update({ ids: [task.id], status: value }),
                  )}
                </TableCell>
                <TableCell>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="block max-w-36 truncate"
                    onClick={() =>
                      setNote({
                        id: task.id,
                        filename: task.filename,
                        text: task.internalNote,
                      })
                    }
                  >
                    {task.internalNote || "添加备注"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {!!query.data && query.data.total > 60 && (
        <div className="flex justify-end gap-2 p-3">
          <Button
            variant="outline"
            disabled={page <= 1}
            onClick={() => {
              setPage(page - 1);
              setChecked([]);
            }}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            disabled={page * 60 >= query.data.total}
            onClick={() => {
              setPage(page + 1);
              setChecked([]);
            }}
          >
            下一页
          </Button>
        </div>
      )}
      <Dialog
        open={!!note}
        onOpenChange={(open) => !open && setNote(undefined)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{note?.filename} 的内部备注</DialogTitle>
          </DialogHeader>
          {note && (
            <form
              className="grid gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void update({ ids: [note.id], internalNote: note.text });
              }}
            >
              <Textarea
                aria-label="摄影师内部备注"
                value={note.text}
                maxLength={2000}
                onChange={(e) => setNote({ ...note, text: e.target.value })}
              />
              <Button disabled={saving}>保存内部备注</Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
