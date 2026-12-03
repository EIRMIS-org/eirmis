import argparse
import io
import json
import os
import re
import tempfile
import zipfile
from pathlib import Path


ROOT = Path.cwd()
TEXT_SUFFIXES = {".html", ".htm", ".json", ".md", ".txt", ".trace", ".network"}
IMAGE_SUFFIXES = {
    ".avif",
    ".bmp",
    ".gif",
    ".heic",
    ".ico",
    ".jpeg",
    ".jpg",
    ".png",
    ".svg",
    ".tif",
    ".tiff",
    ".webp",
}
VIDEO_SUFFIXES = {".avi", ".m4v", ".mkv", ".mov", ".mp4", ".webm"}
LOOSE_MEDIA_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".webm", ".mp4"}
SENSITIVE_KEY = re.compile(
    r"authorization|proxy-authorization|cookie|set-cookie|api[_-]?key|"
    r"access[_-]?token|refresh[_-]?token|token[_-]?hash|token|service[_-]?role|"
    r"auth[-_]?token|magic[-_]?link|secret|"
    r"email[_-]?otp|otp|one[_-]?time[_-]?(?:code|passcode|password)|"
    r"verification[_-]?code|passcode",
    re.IGNORECASE,
)
EMAIL = re.compile(
    r"(?i)(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}(?![A-Z0-9.-])"
)
JWT = re.compile(
    r"(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+"
    r"(?![A-Za-z0-9_-])"
)
SB_SECRET = re.compile(r"(?<![A-Za-z0-9_-])sb_secret_[A-Za-z0-9_-]+")
OTP_PROSE = re.compile(
    r"(?i)(\b(?:one[- ]time\s+(?:code|passcode|password)|email\s+otp|otp|"
    r"verification\s+code|login\s+code|sign[- ]?in\s+code|"
    r"enter\s+(?:this\s+|the\s+)?code|code\s*(?:is|:))\D{0,24})(\d{6,8})\b"
)
MAGIC_LINK = re.compile(
    r"(?i)https?://[^\s\"'<>]*(?:/auth/v1/(?:verify|magiclink|magic-link)|"
    r"[?&]type=magiclink)[^\s\"'<>]*"
)
BEARER = re.compile(r"(?i)(\bbearer\s+)[A-Za-z0-9._~+/=-]+")
QUERY_SECRET = re.compile(
    r"(?i)([?&](?:access_token|refresh_token|token_hash|token|key|code|otp|"
    r"email_otp|apikey|api_key)=)[^&#\s\"'<>]+"
)
HEADER = re.compile(
    r"(?im)(^|\r?\n)(\s*(?:authorization|proxy-authorization|cookie|"
    r"set-cookie|apikey|api[_-]?key)\s*[:=]\s*)([^\r\n]*)"
)
KEY_VALUE = re.compile(
    r"""(?i)(["']?(?:authorization|proxy-authorization|cookie|set-cookie|"""
    r"""apikey|api[_-]?key|access[_-]?token|refresh[_-]?token|token_hash|token|"""
    r"""service[_-]?role|auth[-_]?token|magic[-_]?link|secret|"""
    r"""email[_-]?otp|otp|one[_-]?time[_-]?(?:code|passcode|password)|"""
    r"""verification[_-]?code|passcode)["']?\s*[:=]\s*)"""
    r"""(["']?)([^\s"'`,;&}]+)(["']?)"""
)


def redact_text(value):
    value = MAGIC_LINK.sub("[REDACTED_MAGIC_LINK]", value)
    value = EMAIL.sub("[REDACTED_EMAIL]", value)
    value = JWT.sub("[REDACTED_JWT]", value)
    value = SB_SECRET.sub("[REDACTED_SB_SECRET]", value)
    value = OTP_PROSE.sub(r"\1[REDACTED_OTP]", value)
    value = BEARER.sub(r"\1[REDACTED]", value)
    value = QUERY_SECRET.sub(r"\1[REDACTED]", value)
    value = HEADER.sub(r"\1\2[REDACTED]", value)

    def redact_key_value(match):
        return (
            match.group(1)
            + match.group(2)
            + "[REDACTED]"
            + (match.group(4) if match.group(2) else "")
        )

    return KEY_VALUE.sub(redact_key_value, value)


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


def scrub_structured_text(text, suffix):
    if suffix == ".trace":
        try:
            return "\n".join(
                json.dumps(
                    scrub(json.loads(line)),
                    separators=(",", ":"),
                    ensure_ascii=False,
                )
                for line in text.splitlines()
                if line.strip()
            )
        except json.JSONDecodeError:
            return redact_text(text)

    try:
        return json.dumps(
            scrub(json.loads(text)), separators=(",", ":"), ensure_ascii=False
        )
    except json.JSONDecodeError:
        if suffix == ".network":
            try:
                return "\n".join(
                    json.dumps(
                        scrub(json.loads(line)),
                        separators=(",", ":"),
                        ensure_ascii=False,
                    )
                    for line in text.splitlines()
                    if line.strip()
                )
            except json.JSONDecodeError:
                pass
        return redact_text(text)


def scrub_text_file(path):
    content = path.read_bytes()
    text = decode_text_entry(path.name, content)
    if text is None:
        raise UnicodeError(f"Unable to decode text artifact as text: {path}")
    cleaned = scrub_structured_text(text, path.suffix.lower())
    write_atomically(path, cleaned.encode("utf-8"))


def is_image_entry(name, content):
    if Path(name).suffix.lower() in IMAGE_SUFFIXES:
        return True
    signatures = (
        b"\x89PNG\r\n\x1a\n",
        b"\xff\xd8\xff",
        b"GIF87a",
        b"GIF89a",
        b"BM",
        b"II*\x00",
        b"MM\x00*",
        b"\x00\x00\x01\x00",
    )
    return content.startswith(signatures) or (
        content.startswith(b"RIFF") and content[8:12] == b"WEBP"
    )


def is_video_entry(name, content):
    return Path(name).suffix.lower() in VIDEO_SUFFIXES or (
        content.startswith(b"\x1a\x45\xdf\xa3")
        or (len(content) >= 12 and content[4:8] == b"ftyp")
        or (content.startswith(b"RIFF") and content[8:12] == b"AVI ")
    )


def decode_text_entry(name, content):
    suffix = Path(name).suffix.lower()
    if content.startswith((b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")):
        return content.decode("utf-32")
    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        return content.decode("utf-16")
    if suffix in TEXT_SUFFIXES:
        return content.decode("utf-8-sig")

    if b"\x00" in content:
        return None
    try:
        text = content.decode("utf-8")
    except UnicodeDecodeError:
        return None
    if any(ord(char) < 32 and char not in "\t\n\r\f" for char in text):
        return None
    return text


def scrub_zip_bytes(content, label, depth=0):
    if depth > 10:
        raise ValueError(f"Nested archive depth exceeds limit while scrubbing {label}")

    with zipfile.ZipFile(io.BytesIO(content), "r") as source:
        entries = []
        for info in source.infolist():
            if info.is_dir():
                entries.append((info, None))
                continue
            entry = source.read(info)
            if is_image_entry(info.filename, entry) or is_video_entry(
                info.filename, entry
            ):
                continue

            if info.filename.lower().endswith(".zip") or zipfile.is_zipfile(
                io.BytesIO(entry)
            ):
                entry = scrub_zip_bytes(entry, f"{label}!{info.filename}", depth + 1)
            else:
                text = decode_text_entry(info.filename, entry)
                if text is None:
                    # Fail closed: drop undecodable binary/opaque entries instead of uploading raw bytes.
                    continue
                text = scrub_structured_text(
                    text, Path(info.filename).suffix.lower()
                )
                entry = text.encode("utf-8")
            entries.append((info, entry))

        output = io.BytesIO()
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as target:
            target.comment = source.comment
            for info, entry in entries:
                target.writestr(info, b"" if entry is None else entry)
        return output.getvalue()


def write_atomically(path, content):
    fd, temporary_name = tempfile.mkstemp(dir=path.parent, suffix=path.suffix)
    try:
        with os.fdopen(fd, "wb") as temporary_file:
            temporary_file.write(content)
        os.replace(temporary_name, path)
    finally:
        if os.path.exists(temporary_name):
            os.remove(temporary_name)


def scrub_zip_file(path):
    write_atomically(path, scrub_zip_bytes(path.read_bytes(), str(path)))


def sanitize_test_results(root=ROOT):
    test_results = root / "test-results"
    report = test_results / "report.json"
    if not test_results.is_dir():
        raise FileNotFoundError(f"Expected Playwright output directory: {test_results}")
    if not report.is_file():
        raise FileNotFoundError(f"Expected Playwright JSON report: {report}")

    files = []

    def raise_walk_error(error):
        raise error

    for current, directories, filenames in os.walk(
        test_results, onerror=raise_walk_error
    ):
        for name in directories + filenames:
            path = Path(current) / name
            if path.is_symlink():
                raise RuntimeError(f"Refusing to sanitize symlink in upload tree: {path}")
            if path.is_file():
                files.append(path)
    files.sort()
    for path in files:
        if path.suffix.lower() in LOOSE_MEDIA_SUFFIXES:
            path.unlink()
            continue
        if path.suffix.lower() == ".zip":
            scrub_zip_file(path)
    for path in files:
        if path.suffix.lower() in TEXT_SUFFIXES:
            scrub_text_file(path)


def make_zip(entries):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in entries:
            archive.writestr(name, content)
    return output.getvalue()


def collect_archive_content(content):
    collected = []
    media_entries = []
    with zipfile.ZipFile(io.BytesIO(content), "r") as archive:
        for info in archive.infolist():
            if info.is_dir():
                continue
            entry = archive.read(info)
            if is_image_entry(info.filename, entry) or is_video_entry(
                info.filename, entry
            ):
                media_entries.append(info.filename)
            elif info.filename.lower().endswith(".zip") or zipfile.is_zipfile(
                io.BytesIO(entry)
            ):
                nested_content, nested_media = collect_archive_content(entry)
                collected.extend(nested_content)
                media_entries.extend(nested_media)
            else:
                collected.append(entry)
    return collected, media_entries


def run_self_test():
    fake_jwt = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJmYWtlIn0.signature"
    fake_email = "seeded.user@example.test"
    fake_token = "fake_sensitive_token_123"
    fake_sb_secret = "sb_secret_fake_local_key_9876543210"
    fake_otp = "847291"
    fake_binary_marker = b"\x00\xffOPAQUE_UNDECODABLE_SECRET\x00"
    sensitive_text = (
        f"jwt={fake_jwt}\nemail={fake_email}\naccess_token={fake_token}\n"
        f"Authorization: Bearer {fake_token}\nCookie: session={fake_token}\n"
        f"apikey: {fake_token}\n"
        f"service={fake_sb_secret}\n"
        f"Enter the verification code: {fake_otp}\n"
        f"email_otp={fake_otp}\n"
        f"link=https://example.test/auth/v1/verify?token={fake_token}"
        f"&type=magiclink&email={fake_email}\n"
    )
    trace_event = json.dumps(
        {
            "type": "resource",
            "url": f"https://example.test/?access_token={fake_token}",
            "user": {
                "email": fake_email,
                "jwt": fake_jwt,
                "email_otp": fake_otp,
                "key": fake_sb_secret,
            },
        }
    )
    nested_zip = make_zip(
        [("resources/nested.txt", sensitive_text.encode("utf-8"))]
    )
    trace_zip = make_zip(
        [
            ("trace.trace", (trace_event + "\n").encode("utf-8")),
            ("resources/request.network", sensitive_text.encode("utf-8")),
            ("resources/nested.zip", nested_zip),
            ("resources/opaque.bin", fake_binary_marker),
            ("test-failed-1.png", b"\x89PNG\r\n\x1a\nfake screenshot"),
            ("resources/video", b"\x1a\x45\xdf\xa3fake video"),
        ]
    )

    with tempfile.TemporaryDirectory() as temporary_directory:
        root = Path(temporary_directory)
        test_results = root / "test-results"
        nested_directory = test_results / "nested" / "test-case"
        nested_directory.mkdir(parents=True)
        text_file = nested_directory / "error-context.md"
        report_file = test_results / "report.json"
        trace_file = nested_directory / "trace.zip"
        loose_image = nested_directory / "loose-screenshot.png"
        text_file.write_text(sensitive_text, encoding="utf-8")
        report_file.write_text(
            json.dumps(
                {
                    "user": {"email": fake_email},
                    "token": fake_token,
                    "jwt": fake_jwt,
                    "sb_key": fake_sb_secret,
                    "otp": fake_otp,
                }
            ),
            encoding="utf-8",
        )
        trace_file.write_bytes(trace_zip)
        loose_image.write_bytes(b"\x89PNG\r\n\x1a\nfake loose screenshot")

        sanitize_test_results(root)

        if loose_image.exists():
            raise AssertionError(f"Loose image survived sanitizing: {loose_image}")
        outputs = [text_file.read_bytes(), report_file.read_bytes()]
        archive_content, media = collect_archive_content(trace_file.read_bytes())
        outputs.extend(archive_content)
        combined = b"\n".join(outputs)
        for forbidden in (fake_jwt, fake_email, fake_token, fake_sb_secret, fake_otp):
            if forbidden.encode("utf-8") in combined:
                raise AssertionError(f"Sensitive test value survived: {forbidden}")
        if fake_binary_marker in combined or b"OPAQUE_UNDECODABLE_SECRET" in combined:
            raise AssertionError("Undecodable binary trace entry survived sanitizing")
        if media:
            raise AssertionError(f"Media entries survived sanitizing: {media}")

    print(
        "Self-test passed: text, trace archive, and nested archive contain no "
        "seeded JWT, email, token, sb_secret_, or OTP; undecodable binary and "
        "loose/archived media entries dropped."
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--self-test",
        action="store_true",
        help="exercise text, trace ZIP, and nested ZIP sanitization in a temp directory",
    )
    args = parser.parse_args()
    if args.self_test:
        run_self_test()
    else:
        sanitize_test_results()


if __name__ == "__main__":
    main()
