"""Package and exercise the Windows x64 preview. Run with Python 3.12+ on Windows."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import uuid
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
PG_URL = "https://registry.npmjs.org/@embedded-postgres/windows-x64/-/windows-x64-16.16.0-beta.19.tgz"
PG_SHA512 = "gZaGX69jDQLBTVfw0NjgmsJvMVSkdaS24z/jXRgfpQX4oiQ2KGIGsxEpAleCGGYC7ZxWEZcAo7yGHhE0IXGQhg=="


def postgres(temp, bundle):
    archive = temp / "pg.tgz"
    with urllib.request.urlopen(PG_URL, timeout=90) as source, archive.open("wb") as target:
        shutil.copyfileobj(source, target)
    if hashlib.sha512(archive.read_bytes()).digest() != base64.b64decode(PG_SHA512):
        raise RuntimeError("Unexpected PostgreSQL package checksum")
    with tarfile.open(archive) as tgz:
        tgz.extractall(temp, filter="data")
    runtime = bundle / "postgres"
    shutil.copytree(temp / "package/native", runtime,
                    ignore=shutil.ignore_patterns("*.lib", "*.pdb", "wx*.dll", "testplug.dll"))
    shutil.copyfile(temp / "package/LICENSE.md", runtime / "embedded-postgres-LICENSE.md")
    shutil.copyfile(HERE / "PostgreSQL-LICENSE.txt", runtime / "COPYRIGHT")
    subprocess.run([runtime / "bin/postgres.exe", "--version"], check=True)


def package(args):
    # Inherit the user profile's ACL. A private admin-owned tempfile directory
    # can prevent the restricted PostgreSQL child from loading its DLLs.
    temp = Path(os.environ["LOCALAPPDATA"]) / ("Monica build " + uuid.uuid4().hex)
    temp.mkdir()
    try:
        bundle = temp / "Monica Rust"
        bundle.mkdir()
        postgres(temp, bundle)
        server = bundle / "monica-server.exe"
        shutil.copyfile(args.server, server)
        csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
        subprocess.run([csc, "/nologo", "/platform:x64", "/optimize+", "/target:exe",
                        "/reference:System.Security.dll", "/reference:System.Web.Extensions.dll",
                        f"/out:{bundle / 'Monica Rust.exe'}", HERE / "Launcher.cs"], check=True)
        shutil.copyfile(HERE / "README.txt", bundle / "README.txt")
        shutil.copytree(ROOT / "apps/web/dist", bundle / "web")
        shutil.copyfile(ROOT / "apps/web/node_modules/@fontsource/noto-serif-sc/LICENSE",
                        bundle / "Noto-Serif-SC-LICENSE.txt")
        geo = ROOT / "crates/monica-server/src/pages/geonames"
        shutil.copyfile(geo / "README.md", bundle / "GeoNames.md")
        shutil.copyfile(geo / "PROVENANCE.json", bundle / "GeoNames-PROVENANCE.json")
        metadata = {"source_commit": args.commit, "postgres_url": PG_URL,
                    "postgres_sha512_base64": PG_SHA512, "platform": "windows-x64",
                    "server_sha256": hashlib.sha256(server.read_bytes()).hexdigest()}
        (bundle / "manifest.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
        archive = shutil.make_archive(str(temp / "preview"), "zip", temp, bundle.name)
        unpacked = temp / "extracted"
        shutil.unpack_archive(archive, unpacked)
        pg_bin = unpacked / bundle.name / "postgres/bin"
        for tool in ("postgres.exe", "initdb.exe", "pg_ctl.exe"):
            subprocess.run([pg_bin / tool, "--version"], check=True)
        subprocess.run([unpacked / bundle.name / "Monica Rust.exe", "--smoke-test"],
                       check=True, timeout=600)
        shutil.copyfile(archive, args.output)
    finally:
        shutil.rmtree(temp)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", type=Path, default=ROOT / "target/release/monica-server.exe")
    parser.add_argument("--output", type=Path, default=ROOT / "Monica-Rust-0.1.0-windows-x64.zip")
    parser.add_argument("--commit", default=subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip())
    package(parser.parse_args())
