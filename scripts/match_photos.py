#!/usr/bin/env python3
"""根据选片 TXT 匹配并安全复制本地的 JPEG 和 RAW。"""

import argparse
import csv
import json
import shutil
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

JPEG = {".jpg", ".jpeg"}
RAW = {".raf", ".cr2", ".cr3", ".nef", ".nrw", ".arw", ".dng", ".orf", ".rw2", ".pef", ".srw", ".rwl", ".3fr", ".iiq", ".raw"}
EXPORT_EXTENSIONS = JPEG | RAW | {".png", ".webp"}


def fold(value):
    return unicodedata.normalize("NFC", value).casefold()


def read_list(source, comma):
    with source.open(encoding="utf-8-sig", newline="") as stream:
        values = (name for row in csv.reader(stream) for name in row) if comma else (line.rstrip("\r\n") for line in stream)
        return list(dict.fromkeys(value for value in values if value.strip()))


def scan(directory, recursive):
    originals = defaultdict(list)
    paths = directory.rglob("*") if recursive else directory.iterdir()
    for candidate in sorted(paths):
        if candidate.is_file() and candidate.suffix.lower() in JPEG | RAW:
            originals[fold(candidate.stem)].append(candidate)
    return originals


def match(names, originals, ignore_extension):
    report = {"matched": [], "missing": [], "conflicts": [], "copied": [], "existing": [], "errors": []}
    planned = []
    for name in names:
        original = Path(name)
        suffix = original.suffix.lower()
        lookup = fold(original.stem if suffix in EXPORT_EXTENSIONS else name)
        candidates = originals.get(lookup, [])
        if not ignore_extension and suffix in EXPORT_EXTENSIONS:
            candidates = [item for item in candidates if fold(item.name) == fold(original.name)]
        categories = ([item for item in candidates if item.suffix.lower() in JPEG],
                      [item for item in candidates if item.suffix.lower() in RAW])
        if any(len(items) > 1 for items in categories):
            report["conflicts"].append({"name": name, "candidates": [str(item) for item in candidates]})
        elif not candidates:
            report["missing"].append(name)
        else:
            report["matched"].append({"name": name, "files": [str(item) for item in candidates]})
            planned.extend(candidates)
    return report, list(dict.fromkeys(planned))


def copy_new(source, target):
    with source.open("rb") as incoming, target.open("xb") as outgoing:
        try:
            shutil.copyfileobj(incoming, outgoing)
        except BaseException:
            outgoing.close()
            target.unlink(missing_ok=True)
            raise
    shutil.copystat(source, target)


def main(values=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("selection", type=Path, help="网站导出的 UTF-8 TXT")
    parser.add_argument("source", type=Path, help="拍摄素材目录")
    parser.add_argument("destination", type=Path, help="精修工作目录")
    parser.add_argument("--recursive", action="store_true", help="扫描子目录")
    parser.add_argument("--ignore-extension", action="store_true", help="按文件主名匹配 JPEG 和 RAW")
    parser.add_argument("--comma", action="store_true", help="读取逗号分隔 TXT")
    parser.add_argument("--copy", action="store_true", help="复制匹配文件。默认只生成报告")
    parser.add_argument("--dry-run", action="store_true", help="只生成报告")
    parser.add_argument("--report", type=Path, default=Path("match-report.json"), help="JSON 报告路径")
    args = parser.parse_args(values)
    if not args.source.is_dir() or not args.selection.is_file():
        parser.error("素材目录或选片 TXT 不存在")
    source = args.source.resolve()
    destination = args.destination.resolve()
    if destination == source or source in destination.parents:
        parser.error("精修工作目录必须在素材目录之外")
    report, planned = match(read_list(args.selection, args.comma), scan(source, args.recursive), args.ignore_extension)
    dry_run = args.dry_run or not args.copy
    report["dry_run"] = dry_run
    if not dry_run:
        destination.mkdir(parents=True, exist_ok=True)
        known = {fold(item.name) for item in destination.iterdir()}
        for item in planned:
            target = destination / item.name
            if fold(item.name) in known:
                report["existing"].append(str(target))
                continue
            try:
                copy_new(item, target)
                known.add(fold(item.name))
                report["copied"].append(str(target))
            except FileExistsError:
                report["existing"].append(str(target))
            except OSError as error:
                report["errors"].append({"source": str(item), "error": str(error)})
    try:
        with args.report.open("x", encoding="utf-8") as output:
            output.write(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    except FileExistsError:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        print("报告文件已存在，结果已输出到终端。", file=sys.stderr)
    for item in report["missing"]:
        print(f"未匹配 {item}")
    for item in report["conflicts"]:
        print(f"同名冲突 {item['name']}" + "".join(f"\n  {name}" for name in item["candidates"]))
    print(f"匹配 {len(report['matched'])} 条，复制 {len(report['copied'])} 个文件，报告 {args.report}")
    return 2 if report["missing"] or report["conflicts"] or report["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
