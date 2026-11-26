"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { json } from "@/lib/api";
import {
  cloudFields,
  cloudProviders,
  storageLabels,
  type CloudStorage,
} from "@/schemas/storage";

type Provider = keyof typeof storageLabels;
type Action = "test" | "save";

export function StorageForm({
  configs,
  ossEndpoints,
}: {
  configs: CloudStorage[];
  ossEndpoints: string[];
}) {
  const router = useRouter();
  const active = configs.find((config) => config.active);
  const [provider, setProvider] = useState<Provider>(
    active?.provider ?? "LOCAL",
  );
  const [profile, setProfile] = useState(active?.id ?? "");
  const [pending, setPending] = useState<Action | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const saved = configs.find((config) => config.id === profile);
  const fields = provider === "LOCAL" ? null : cloudFields[provider];

  return (
    <form
      className="surface grid max-w-2xl gap-5 p-5"
      onChange={() => {
        setError("");
        setMessage("");
      }}
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const action: Action =
          submitter instanceof HTMLButtonElement && submitter.value === "test"
            ? "test"
            : "save";
        const values = new FormData(form);
        if (values.get("endpoint") === "__default") values.delete("endpoint");
        setPending(action);
        setError("");
        setMessage("");
        try {
          await json("/api/settings/storage", "POST", {
            ...Object.fromEntries(values),
            provider,
            action,
          });
          if (action === "test")
            setMessage(
              provider === "LOCAL"
                ? "连接测试通过"
                : "连接测试通过。签名读写正常，匿名读取和写入均被拒绝。",
            );
          else {
            for (const element of form.querySelectorAll<HTMLInputElement>(
              "input[type=password]",
            ))
              element.value = "";
            toast.success("存储设置已保存");
            router.refresh();
          }
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "存储操作失败");
        } finally {
          setPending(null);
        }
      }}
    >
      <div className="grid gap-1">
        <h2 className="font-semibold">新文件存储位置</h2>
        <p className="muted text-sm">
          当前使用{" "}
          {active
            ? `${storageLabels[active.provider]} · ${active.bucket}`
            : "服务器本地"}
          。 切换后，已有文件继续从原存储读取。
        </p>
      </div>
      <fieldset disabled={pending !== null} className="grid gap-4">
        <div className="field">
          <Label htmlFor="storage-provider">存储服务</Label>
          <Select
            value={provider}
            onValueChange={(value: Provider) => {
              setProvider(value);
              setProfile(
                configs.find((config) => config.provider === value)?.id ?? "",
              );
              setMessage("");
              setError("");
            }}
          >
            <SelectTrigger id="storage-provider">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="LOCAL">服务器本地（默认）</SelectItem>
              {cloudProviders.map((value) => (
                <SelectItem key={value} value={value}>
                  {storageLabels[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {fields ? (
          <>
            <div className="grid gap-1">
              <p className="text-sm font-medium">访问权限 · 私有读写</p>
              <p className="muted text-sm">
                请在云服务控制台将存储桶设为私有，关闭匿名读取和写入。系统通过短期签名授权上传和查看照片。
                CORS 请允许本站发起上传，并公开 ETag 响应头。
              </p>
            </div>
            {configs.some((config) => config.provider === provider) && (
              <div className="field">
                <Label htmlFor="storage-profile">已保存的存储桶</Label>
                <Select
                  value={profile || "new"}
                  onValueChange={(value) => {
                    setProfile(value === "new" ? "" : value);
                    setError("");
                    setMessage("");
                  }}
                >
                  <SelectTrigger id="storage-profile">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {configs
                      .filter((config) => config.provider === provider)
                      .map((config) => (
                        <SelectItem key={config.id} value={config.id}>
                          {config.bucket} · {config.region}
                        </SelectItem>
                      ))}
                    <SelectItem value="new">配置另一个桶</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            <div
              key={`${provider}:${profile}`}
              className="grid gap-4 sm:grid-cols-2"
            >
              <div className="field">
                <Label htmlFor="storage-region">
                  {provider === "QINIU" ? "S3 地域代码" : "地域代码"}
                </Label>
                <Input
                  id="storage-region"
                  name="region"
                  defaultValue={saved?.region}
                  placeholder={fields.region}
                  readOnly={Boolean(saved)}
                  required
                />
                {provider === "QINIU" && (
                  <p className="muted text-xs">
                    请填写 S3 Region ID。华南 z2 对应 cn-south-1，不能直接填写 z2。
                  </p>
                )}
              </div>
              <div className="field">
                <Label htmlFor="storage-bucket">
                  {provider === "TENCENT"
                    ? "桶名（含 APPID）"
                    : provider === "QINIU"
                      ? "S3 空间名"
                      : "桶名"}
                </Label>
                <Input
                  id="storage-bucket"
                  name="bucket"
                  defaultValue={saved?.bucket}
                  placeholder={fields.bucket}
                  readOnly={Boolean(saved)}
                  required
                />
              </div>
              {provider === "ALIYUN" && (
                <div className="field sm:col-span-2">
                  <Label htmlFor="storage-endpoint">OSS 访问域名</Label>
                  <Select
                    name="endpoint"
                    key={saved?.endpoint ?? "default"}
                    defaultValue={saved?.endpoint ?? "__default"}
                  >
                    <SelectTrigger id="storage-endpoint">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__default">
                        阿里云 S3 兼容端点（签名访问）
                      </SelectItem>
                      {ossEndpoints.map((origin) => (
                        <SelectItem key={origin} value={origin}>
                          {origin}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="muted text-xs">
                    如 OSS 账户要求使用自定义域名，由部署管理员将 HTTPS
                    域名加入服务器配置。
                  </p>
                </div>
              )}
              <div className="field">
                <Label htmlFor="storage-key-id">{fields.keyId}</Label>
                <Input
                  id="storage-key-id"
                  name="accessKeyId"
                  type="password"
                  autoComplete="new-password"
                  required={!saved}
                />
              </div>
              <div className="field">
                <Label htmlFor="storage-key-secret">{fields.secret}</Label>
                <Input
                  id="storage-key-secret"
                  name="secretAccessKey"
                  type="password"
                  autoComplete="new-password"
                  required={!saved}
                />
              </div>
              {saved && (
                <p className="muted text-xs sm:col-span-2">
                  同时留空可继续使用这个桶的已保存密钥。
                </p>
              )}
            </div>
          </>
        ) : (
          <p className="muted text-sm">
            使用部署时配置的默认存储。标准 Docker
            部署将文件保存在服务器的数据卷中。
          </p>
        )}
      </fieldset>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="text-sm" role="status">
          {message}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          value="test"
          type="submit"
          variant="outline"
          disabled={pending !== null}
        >
          {pending === "test" ? "测试中…" : "测试连接"}
        </Button>
        <Button value="save" type="submit" disabled={pending !== null}>
          {pending === "save" ? "验证并保存中…" : "保存存储设置"}
        </Button>
      </div>
    </form>
  );
}
