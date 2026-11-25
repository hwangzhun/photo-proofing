export const defaultTimeZone = "Asia/Shanghai";

export function formatDate(
  value: string | Date | null | undefined,
  timeZone = defaultTimeZone,
  includeTime = false,
) {
  if (!value) return "—";
  const options: Intl.DateTimeFormatOptions = {
    timeZone,
    dateStyle: "medium",
    ...(includeTime && { timeStyle: "short" }),
  };
  return new Intl.DateTimeFormat("zh-CN", options).format(new Date(value));
}

export function dateTimeInput(value: string | Date | null, timeZone: string) {
  if (!value) return "";
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    formatter
      .formatToParts(new Date(value))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function fromWallTime(value: string, timeZone: string) {
  if (!value) return null;
  const wall = Date.parse(value + "Z");
  if (!Number.isFinite(wall)) throw new Error("请输入有效的日期及时间");
  // Test offsets on both sides of a daylight-saving transition.
  const offsets = [-86_400_000, 0, 86_400_000].map((delta) => {
    const date = new Date(wall + delta);
    return Date.parse(dateTimeInput(date, timeZone) + "Z") - date.getTime();
  });
  const instant = offsets
    .map((offset) => wall - offset)
    .sort((a, b) => a - b)
    .find(
      (candidate) => dateTimeInput(new Date(candidate), timeZone) === value,
    );
  if (instant === undefined)
    throw new Error("此时间在工作室时区不存在，请选择其他时间");
  return new Date(instant).toISOString();
}
