import json
import os
import re
import tempfile
import zipfile
from pathlib import Path


ROOT = Path.cwd()
SENSITIVE_KEY = re.compile(
    r"authorization|proxy-authorization|cookie|set-cookie|apikey|"
    r"access[_-]?token|refresh[_-]?token|service[_-]?role|auth[-_]?token|secret",
    re.IGNORECASE,
)
SENSITIVE_TEXT = re.compile(
    r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+|"
    r"([?&](?:access_token|refresh_token|token|key|code)=)[^&#\s\"']+"
)
SENSITIVE_TEXT_KEY = re.compile(
    r"""(?i)(["']?(?:authorization|cookie|set-cookie|apikey|access[_-]?token|"""
    r"""refresh[_-]?token|service[_-]?role|auth[-_]?token|secret)["']?\s*[:=]\s*["'])"""
    r"""[^"']+(["'])"""
)


def redact_text(value):
    value = SENSITIVE_TEXT.sub(
        lambda match: f"{match.group(1) or match.group(2)}[REDACTED]", value
    )
    return SENSITIVE_TEXT_KEY.sub(r"\1[REDACTED]\2", value)


def scrub(value):
    if isinstance(value, dict):
        sensitive_storage = any(
            key.lower() == "name"
            and isinstance(item, str)
            and SENSITIVE_KEY.search(item)
            for key, item in value.items()
        )
        return {
            key: "[REDACTED]"
            if SENSITIVE_KEY.search(key) or (sensitive_storage and key == "value")
            else scrub(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [scrub(item) for item in value]
    if isinstance(value, str):
        return redact_text(value)
    return value


def scrub_trace(path):
    with zipfile.ZipFile(path, "r") as source:
        entries = [(info, source.read(info.filename)) for info in source.infolist()]

    fd, temporary_name = tempfile.mkstemp(dir=path.parent, suffix=".zip")
    os.close(fd)
    try:
        with zipfile.ZipFile(temporary_name, "w", zipfile.ZIP_DEFLATED) as target:
            for info, content in entries:
                try:
                    text = content.decode("utf-8")
                except UnicodeDecodeError:
                    cleaned = content
                else:
                    if info.filename.endswith((".json", ".trace")):
                        try:
                            if info.filename.endswith(".trace"):
                                lines = [
                                    json.dumps(scrub(json.loads(line)), separators=(",", ":"))
                                    for line in text.splitlines()
                                    if line.strip()
                                ]
                                text = "\n".join(lines)
                            else:
                                text = json.dumps(scrub(json.loads(text)), separators=(",", ":"))
                        except json.JSONDecodeError:
                            text = redact_text(text)
                    else:
                        text = redact_text(text)
                    cleaned = text.encode("utf-8")
                target.writestr(info, cleaned)
        os.replace(temporary_name, path)
    finally:
        if os.path.exists(temporary_name):
            os.remove(temporary_name)


def scrub_report():
    report = ROOT / "playwright-report"
    if not report.exists():
        return
    for path in report.rglob("*"):
        if path.suffix not in {".html", ".json", ".txt", ".md"}:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        if path.suffix == ".json":
            try:
                text = json.dumps(scrub(json.loads(text)), separators=(",", ":"))
            except json.JSONDecodeError:
                text = redact_text(text)
        else:
            text = redact_text(text)
        path.write_text(text, encoding="utf-8")


def main():
    test_results = ROOT / "test-results"
    if test_results.exists():
        for trace in test_results.rglob("*.zip"):
            scrub_trace(trace)
    scrub_report()


if __name__ == "__main__":
    main()
